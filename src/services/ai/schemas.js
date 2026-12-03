import { z } from 'zod';

export const noteOptionsSchema = z.object({
  handwriting: z.enum(['neat', 'rounded', 'quick']).default('neat'),
  paper: z.enum(['ruled', 'plain', 'grid']).default('ruled'),
  ink: z.enum(['blue', 'black']).default('blue'),
  notes_style: z.enum(['full', 'summary', 'key_points']).default('full'),
  language_hint: z.string().max(32).optional(),
  header: z
    .object({
      subject: z.string().max(120).optional(),
      title: z.string().max(120).optional(),
      teacher: z.string().max(120).optional(),
      class: z.string().max(120).optional(),
      date: z.string().max(60).optional(),
    })
    .default({}),
});

export const extractedBlockTypeEnum = z.enum([
  'heading',
  'paragraph',
  'bullet_list',
  'numbered_list',
  'definition',
  'example',
  'code',
  'formula',
  'table',
  'note',
]);

export const noteBlockTypeEnum = z.enum([
  'heading',
  'paragraph',
  'bullet_list',
  'numbered_list',
  'definition',
  'example',
  'code',
  'formula',
  'table',
  'note',
  'boxed_result',
]);

export const confidenceEnum = z.enum(['high', 'medium', 'low']);

function validateBlockFields(block, ctx) {
  switch (block.type) {
    case 'heading':
      if (!block.text || block.text.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'heading block requires non-empty text',
          path: ['text'],
        });
      }
      if (
        typeof block.level !== 'number' ||
        !Number.isInteger(block.level) ||
        block.level < 1 ||
        block.level > 3
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'heading block requires integer level 1 to 3',
          path: ['level'],
        });
      }
      break;

    case 'paragraph':
    case 'example':
    case 'formula':
    case 'note':
    case 'boxed_result':
    case 'code':
      if (!block.text || block.text.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${block.type} block requires non-empty text`,
          path: ['text'],
        });
      }
      break;

    case 'definition':
      if (!block.term || block.term.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'definition block requires non-empty term',
          path: ['term'],
        });
      }
      if (!block.text || block.text.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'definition block requires non-empty text',
          path: ['text'],
        });
      }
      break;

    case 'bullet_list':
    case 'numbered_list':
      if (!Array.isArray(block.items) || block.items.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${block.type} block requires non-empty items array`,
          path: ['items'],
        });
      }
      break;

    case 'table':
      if (!Array.isArray(block.rows) || block.rows.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'table block requires non-empty rows array',
          path: ['rows'],
        });
      } else {
        const width = block.rows[0]?.length ?? 0;
        if (width === 0 || block.rows.some((r) => r.length !== width)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'table rows must all have the same non-zero width',
            path: ['rows'],
          });
        }
      }
      break;
  }
}

export const extractedBlockSchema = z
  .object({
    type: extractedBlockTypeEnum,
    level: z.number().int().nullable(),
    text: z.string().nullable(),
    term: z.string().nullable(),
    items: z.array(z.string()).nullable(),
    rows: z.array(z.array(z.string())).nullable(),
    code_language: z.string().nullable(),
    confidence: confidenceEnum,
    unclear: z.array(z.string()),
  })
  .superRefine(validateBlockFields);

export const pageExtractionSchema = z
  .object({
    page: z.number().int().min(1),
    usable: z.boolean(),
    unusable_reason: z
      .enum(['blurry', 'no_text', 'not_a_book_page'])
      .nullable(),
    language: z.string().min(2),
    blocks: z.array(extractedBlockSchema),
  })
  .superRefine((val, ctx) => {
    if (!val.usable && val.unusable_reason === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'unusable_reason is required when usable is false',
        path: ['unusable_reason'],
      });
    }
    if (val.usable && val.blocks.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'usable page must include at least one extracted block',
        path: ['blocks'],
      });
    }
  });

export const noteBlockSchema = z
  .object({
    id: z.string().min(1),
    type: noteBlockTypeEnum,
    level: z.number().int().nullable(),
    text: z.string().nullable(),
    term: z.string().nullable(),
    items: z.array(z.string()).nullable(),
    rows: z.array(z.array(z.string())).nullable(),
    code_language: z.string().nullable(),
    confidence: confidenceEnum,
    source_pages: z.array(z.number().int().min(1)).min(1),
    is_generated_solution: z.boolean().nullable().optional(),
  })
  .superRefine(validateBlockFields);

export const noteFlagSchema = z.object({
  block_id: z.string().min(1),
  reason: z.enum([
    'unclear_text',
    'low_confidence',
    'possible_missing_content',
  ]),
});

export const noteDocumentSchema = z.object({
  schema_version: z.literal('1.0'),
  title: z.string().min(1).max(80),
  subject: z.string().nullable(),
  language: z.string().min(2),
  blocks: z.array(noteBlockSchema).min(1),
  flags: z.array(noteFlagSchema),
});

// Flat JSON Schemas for Gemini responseSchema (no unions, nullable fields explicitly allowed)
export const stageAGeminiResponseSchema = {
  type: 'OBJECT',
  required: ['page', 'usable', 'unusable_reason', 'language', 'blocks'],
  properties: {
    page: { type: 'INTEGER' },
    usable: { type: 'BOOLEAN' },
    unusable_reason: {
      type: 'STRING',
      nullable: true,
      enum: ['blurry', 'no_text', 'not_a_book_page'],
    },
    language: { type: 'STRING' },
    blocks: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: [
          'type',
          'level',
          'text',
          'term',
          'items',
          'rows',
          'code_language',
          'confidence',
          'unclear',
        ],
        properties: {
          type: {
            type: 'STRING',
            enum: [
              'heading',
              'paragraph',
              'bullet_list',
              'numbered_list',
              'definition',
              'example',
              'code',
              'formula',
              'table',
              'note',
            ],
          },
          level: { type: 'INTEGER', nullable: true },
          text: { type: 'STRING', nullable: true },
          term: { type: 'STRING', nullable: true },
          items: {
            type: 'ARRAY',
            nullable: true,
            items: { type: 'STRING' },
          },
          rows: {
            type: 'ARRAY',
            nullable: true,
            items: {
              type: 'ARRAY',
              items: { type: 'STRING' },
            },
          },
          code_language: { type: 'STRING', nullable: true },
          confidence: {
            type: 'STRING',
            enum: ['high', 'medium', 'low'],
          },
          unclear: {
            type: 'ARRAY',
            items: { type: 'STRING' },
          },
        },
      },
    },
  },
};

export const stageBGeminiResponseSchema = {
  type: 'OBJECT',
  required: ['schema_version', 'title', 'subject', 'language', 'blocks', 'flags'],
  properties: {
    schema_version: { type: 'STRING', enum: ['1.0'] },
    title: { type: 'STRING' },
    subject: { type: 'STRING', nullable: true },
    language: { type: 'STRING' },
    blocks: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: [
          'id',
          'type',
          'level',
          'text',
          'term',
          'items',
          'rows',
          'code_language',
          'confidence',
          'source_pages',
        ],
        properties: {
          id: { type: 'STRING' },
          type: {
            type: 'STRING',
            enum: [
              'heading',
              'paragraph',
              'bullet_list',
              'numbered_list',
              'definition',
              'example',
              'code',
              'formula',
              'table',
              'note',
              'boxed_result',
            ],
          },
          level: { type: 'INTEGER', nullable: true },
          text: { type: 'STRING', nullable: true },
          term: { type: 'STRING', nullable: true },
          items: {
            type: 'ARRAY',
            nullable: true,
            items: { type: 'STRING' },
          },
          rows: {
            type: 'ARRAY',
            nullable: true,
            items: {
              type: 'ARRAY',
              items: { type: 'STRING' },
            },
          },
          code_language: { type: 'STRING', nullable: true },
          confidence: {
            type: 'STRING',
            enum: ['high', 'medium', 'low'],
          },
          source_pages: {
            type: 'ARRAY',
            items: { type: 'INTEGER' },
          },
          is_generated_solution: {
            type: 'BOOLEAN',
            nullable: true,
          },
        },
      },
    },
    flags: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['block_id', 'reason'],
        properties: {
          block_id: { type: 'STRING' },
          reason: {
            type: 'STRING',
            enum: ['unclear_text', 'low_confidence', 'possible_missing_content'],
          },
        },
      },
    },
  },
};
