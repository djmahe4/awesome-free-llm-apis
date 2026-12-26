import { describe, it, expect } from 'vitest';
import { formatToolResult } from '../src/utils/mcp-formatter.js';

describe('formatToolResult', () => {
  it('formats object results as Markdown with fenced JSON', () => {
    const out = formatToolResult('get_token_stats', { success: true, totalTokens: 42 });
    expect(out.isError).toBe(false);
    expect(out.text).toContain('## get_token_stats');
    expect(out.text).toContain('**Status**: OK');
    expect(out.text).toContain('### Summary');
    expect(out.text).toContain('- **totalTokens**: 42');
    expect(out.text).toContain('```json');
  });

  it('paginates known list keys with slidable window metadata', () => {
    const providers = Array.from({ length: 5 }, (_, i) => ({ id: `p${i + 1}` }));
    const page1 = formatToolResult('list_providers', { providers }, { page: 1, pageSize: 2 });
    expect(page1.isError).toBe(false);
    expect(page1.text).toContain('- **key**: providers');
    expect(page1.text).toContain('- **page**: 1');
    expect(page1.text).toContain('- **pageSize**: 2');
    expect(page1.text).toContain('- **total**: 5');
    expect(page1.text).toContain('- **hasMore**: true');
    expect(page1.text).toContain('- **nextCursor**: page:2');
    expect(page1.text).toContain('"p1"');
    expect(page1.text).toContain('"p2"');
    expect(page1.text).not.toContain('"p3"');

    const page3 = formatToolResult('list_providers', { providers }, { page: 3, pageSize: 2 });
    expect(page3.text).toContain('- **hasMore**: false');
    expect(page3.text).toContain('- **nextCursor**: none');
    expect(page3.text).toContain('"p5"');
  });

  it('detects isError across supported error shapes', () => {
    expect(formatToolResult('t', { isError: true }).isError).toBe(true);
    expect(formatToolResult('t', { success: false, error: 'boom' }).isError).toBe(true);
    expect(formatToolResult('t', { ok: false }).isError).toBe(true);
    expect(formatToolResult('t', { error: 'bad' }).isError).toBe(true);
    expect(formatToolResult('t', { success: true, error: 'warn' }).isError).toBe(false);
  });

  it('handles top-level array results with pagination', () => {
    const out = formatToolResult('list_skills', ['a', 'b', 'c'], { page: 2, pageSize: 2 });
    expect(out.isError).toBe(false);
    expect(out.text).toContain('- **total**: 3');
    expect(out.text).toContain('- **hasMore**: false');
    expect(out.text).toContain('"c"');
    expect(out.text).not.toContain('"a"');
  });
});
