import { describe, expect, it } from 'vitest';
import {
  runWithValidationAndRepair,
  validateStageBOutput,
} from '../../src/services/ai/validate.js';
import { parseScriptSegments } from '../../src/services/render/layout.js';

const sampleStageAPages = [
  {
    page: 1,
    usable: true,
    unusable_reason: null,
    language: 'en',
    blocks: [
      {
        type: 'heading',
        level: 1,
        text: 'Functions in C',
        term: null,
        items: null,
        rows: null,
        code_language: null,
        confidence: 'high',
        unclear: [],
      },
      {
        type: 'code',
        level: null,
        text: 'int add(int a, int b) {\n  return a + b;\n}',
        term: null,
        items: null,
        rows: null,
        code_language: 'c',
        confidence: 'high',
        unclear: [],
      },
    ],
  },
];

describe('Validation, repair, and script parsing', () => {
  it('triggers one repair call on invalid JSON and succeeds when repaired', async () => {
    let repairCount = 0;
    const validStageB = JSON.stringify({
      schema_version: '1.0',
      title: 'Functions in C',
      subject: 'Programming in C',
      language: 'en',
      blocks: [
        {
          id: 'b1',
          type: 'heading',
          level: 1,
          text: 'Functions in C',
          term: null,
          items: null,
          rows: null,
          code_language: null,
          confidence: 'high',
          source_pages: [1],
        },
        {
          id: 'b2',
          type: 'code',
          level: null,
          text: 'int add(int a, int b) {\n  return a + b;\n}',
          term: null,
          items: null,
          rows: null,
          code_language: 'c',
          confidence: 'high',
          source_pages: [1],
        },
      ],
      flags: [],
    });

    const res = await runWithValidationAndRepair({
      stageName: 'stage_b_test',
      validate: (raw) => validateStageBOutput(raw, sampleStageAPages),
      callInitial: async () => '{ invalid json',
      callRepair: async () => {
        repairCount += 1;
        return validStageB;
      },
    });

    expect(repairCount).toBe(1);
    expect(res.title).toBe('Functions in C');
  });

  it('rejects Stage B output when code is rewritten', () => {
    const rewritten = JSON.stringify({
      schema_version: '1.0',
      title: 'Functions in C',
      subject: 'Programming in C',
      language: 'en',
      blocks: [
        {
          id: 'b1',
          type: 'heading',
          level: 1,
          text: 'Functions in C',
          term: null,
          items: null,
          rows: null,
          code_language: null,
          confidence: 'high',
          source_pages: [1],
        },
        {
          id: 'b2',
          type: 'code',
          level: null,
          text: 'int sum(int x, int y) { return x + y; }',
          term: null,
          items: null,
          rows: null,
          code_language: 'c',
          confidence: 'high',
          source_pages: [1],
        },
      ],
      flags: [],
    });

    const check = validateStageBOutput(rewritten, sampleStageAPages);
    expect(check.ok).toBe(false);
    expect(check.errors.some((e) => e.includes('Code block b2'))).toBe(true);
  });

  it('rejects Stage B output when a usable page is missing or flag points to unknown block', () => {
    const twoPages = [
      ...sampleStageAPages,
      { ...sampleStageAPages[0], page: 2 },
    ];
    const missingPage = JSON.stringify({
      schema_version: '1.0',
      title: 'Functions in C',
      subject: null,
      language: 'en',
      blocks: [
        {
          id: 'b1',
          type: 'heading',
          level: 1,
          text: 'Functions in C',
          term: null,
          items: null,
          rows: null,
          code_language: null,
          confidence: 'high',
          source_pages: [1],
        },
      ],
      flags: [{ block_id: 'b99', reason: 'unclear_text' }],
    });

    const check = validateStageBOutput(missingPage, twoPages);
    expect(check.ok).toBe(false);
    expect(check.errors.some((e) => e.includes('Usable page 2'))).toBe(true);
    expect(check.errors.some((e) => e.includes('unknown block_id: b99'))).toBe(true);
  });

  it('rejects Stage B full mode when a definition term or table from Stage A is dropped', () => {
    const pagesWithDefAndTable = [
      {
        ...sampleStageAPages[0],
        blocks: [
          ...sampleStageAPages[0].blocks,
          {
            type: 'definition',
            level: null,
            text: 'A function calling itself.',
            term: 'Recursion',
            items: null,
            rows: null,
            code_language: null,
            confidence: 'high',
            unclear: [],
          },
          {
            type: 'table',
            level: null,
            text: null,
            term: null,
            items: null,
            rows: [
              ['Type', 'Size'],
              ['int', '4'],
            ],
            code_language: null,
            confidence: 'high',
            unclear: [],
          },
        ],
      },
    ];

    const droppedOutput = JSON.stringify({
      schema_version: '1.0',
      title: 'Functions in C',
      subject: 'Programming in C',
      language: 'en',
      blocks: [
        {
          id: 'b1',
          type: 'heading',
          level: 1,
          text: 'Functions in C',
          term: null,
          items: null,
          rows: null,
          code_language: null,
          confidence: 'high',
          source_pages: [1],
        },
        {
          id: 'b2',
          type: 'code',
          level: null,
          text: 'int add(int a, int b) {\n  return a + b;\n}',
          term: null,
          items: null,
          rows: null,
          code_language: 'c',
          confidence: 'high',
          source_pages: [1],
        },
      ],
      flags: [],
    });

    const check = validateStageBOutput(droppedOutput, pagesWithDefAndTable, 'full');
    expect(check.ok).toBe(false);
    expect(check.errors.some((e) => e.includes('Full mode must keep all 1 tables'))).toBe(true);
    expect(check.errors.some((e) => e.includes('dropped definition term: "recursion"'))).toBe(true);
  });

  it('allows generated solution code for unsolved questions while keeping printed Stage A code verbatim', () => {
    const withSolution = JSON.stringify({
      schema_version: '1.0',
      title: 'Functions in C',
      subject: 'Programming in C',
      language: 'en',
      blocks: [
        {
          id: 'b1',
          type: 'heading',
          level: 1,
          text: 'Functions in C',
          term: null,
          items: null,
          rows: null,
          code_language: null,
          confidence: 'high',
          source_pages: [1],
          is_generated_solution: false,
        },
        {
          id: 'b2',
          type: 'code',
          level: null,
          text: 'int add(int a, int b) {\n  return a + b;\n}',
          term: null,
          items: null,
          rows: null,
          code_language: 'c',
          confidence: 'high',
          source_pages: [1],
          is_generated_solution: false,
        },
        {
          id: 'b3',
          type: 'heading',
          level: 3,
          text: 'Q1. How is a function returning pointer declared?',
          term: null,
          items: null,
          rows: null,
          code_language: null,
          confidence: 'high',
          source_pages: [1],
          is_generated_solution: false,
        },
        {
          id: 'b4',
          type: 'code',
          level: null,
          text: 'int *findMax(int *a, int n);',
          term: null,
          items: null,
          rows: null,
          code_language: 'c',
          confidence: 'high',
          source_pages: [1],
          is_generated_solution: true,
        },
      ],
      flags: [],
    });

    const check = validateStageBOutput(withSolution, sampleStageAPages, 'full');
    expect(check.ok).toBe(true);

    const strictCheck = validateStageBOutput(withSolution, sampleStageAPages, 'full', {
      forbidGeneratedSolutions: true,
    });
    expect(strictCheck.ok).toBe(false);
    expect(strictCheck.errors.some((e) => e.includes('is_generated_solution=true'))).toBe(
      true
    );
  });

  it('parses superscript and subscript notation cleanly', () => {
    const segs = parseScriptSegments('x^{2} + H_{2}O = y');
    expect(segs).toEqual([
      { text: 'x', script: 'normal' },
      { text: '2', script: 'sup' },
      { text: ' + H', script: 'normal' },
      { text: '2', script: 'sub' },
      { text: 'O = y', script: 'normal' },
    ]);
  });
});
