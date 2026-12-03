import { GoogleGenAI } from '@google/genai';
import {
  AiBadOutputError,
  AiMaxTokensError,
  AiSafetyBlockError,
} from './keyPool.js';

export function createGeminiService({ keyPool, db, models, timeoutMs = 60_000 }) {
  const clients = new Map();

  function getClient(keyState) {
    let client = clients.get(keyState.alias);
    if (!client) {
      client = new GoogleGenAI({
        apiKey: keyState.apiKey,
        httpOptions: { timeout: timeoutMs },
      });
      clients.set(keyState.alias, client);
    }
    return client;
  }

  async function generateJson({
    noteId,
    stage,
    model,
    systemInstruction,
    contents,
    responseSchema,
    temperature,
    maxOutputTokens = 8192,
    mediaResolution,
  }) {
    return keyPool.execute(async (keyState) => {
      const start = Date.now();
      const client = getClient(keyState);

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        const config = {
          systemInstruction,
          temperature,
          maxOutputTokens,
          responseMimeType: 'application/json',
          responseSchema,
          abortSignal: controller.signal,
        };
        if (/gemini-3/i.test(model)) {
          config.thinkingConfig = { thinkingLevel: 'minimal' };
        } else if (/gemini-2\.5/i.test(model)) {
          config.thinkingConfig = { thinkingBudget: 0 };
        }
        if (mediaResolution) {
          config.mediaResolution = mediaResolution;
        }

        let response;
        try {
          response = await client.models.generateContent({
            model,
            contents,
            config,
          });
        } finally {
          clearTimeout(timer);
        }

        const latencyMs = Date.now() - start;
        const candidate = response?.candidates?.[0];
        const finishReason = candidate?.finishReason;

        await db
          .recordAiCall({
            noteId,
            stage,
            keyAlias: keyState.alias,
            model,
            status: finishReason || 'ok',
            httpStatus: 200,
            latencyMs,
            inputTokens: response?.usageMetadata?.promptTokenCount ?? null,
            outputTokens: response?.usageMetadata?.candidatesTokenCount ?? null,
            error: null,
          })
          .catch(() => {});

        if (finishReason === 'SAFETY' || finishReason === 'PROHIBITED_CONTENT') {
          throw new AiSafetyBlockError(`Gemini blocked output (${finishReason})`);
        }
        if (finishReason === 'MAX_TOKENS') {
          throw new AiMaxTokensError('Gemini hit MAX_TOKENS limit');
        }

        const rawText = response?.text ?? '';
        if (!rawText.trim()) {
          throw new AiBadOutputError('Gemini returned empty response text');
        }
        return rawText;
      } catch (err) {
        const latencyMs = Date.now() - start;
        if (
          !(err instanceof AiSafetyBlockError) &&
          !(err instanceof AiMaxTokensError) &&
          !(err instanceof AiBadOutputError)
        ) {
          await db
            .recordAiCall({
              noteId,
              stage,
              keyAlias: keyState.alias,
              model,
              status: 'error',
              httpStatus: err?.status ?? err?.statusCode ?? null,
              latencyMs,
              inputTokens: null,
              outputTokens: null,
              error: String(err?.message ?? 'unknown error').slice(0, 300),
            })
            .catch(() => {});
        }
        throw err;
      }
    });
  }

  return {
    models,
    generateJson,
  };
}
