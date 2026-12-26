export interface FormatToolResultOptions {
  page?: number;
  pageSize?: number;
}

export interface FormattedToolResult {
  text: string;
  isError: boolean;
}

const LIST_KEYS = [
  'items',
  'tools',
  'providers',
  'skills',
  'runs',
  'tasks',
  'nodes',
  'records',
  'pages',
] as const;

function detectIsError(result: unknown): boolean {
  if (!result || typeof result !== 'object') {
    return false;
  }
  const obj = result as Record<string, unknown>;
  return Boolean(
    obj.isError === true ||
      obj.success === false ||
      obj.ok === false ||
      (obj.error && !obj.success)
  );
}

function formatSummaryEntries(obj: Record<string, unknown>, excludeKey?: string): string[] {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    if (key === excludeKey) continue;
    if (value === undefined) continue;
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      lines.push(`- **${key}**: ${String(value)}`);
    }
  }
  return lines;
}

/**
 * Format a raw tool result as Markdown-first text with slidable pagination
 * for known list keys and normalized `isError` detection.
 */
export function formatToolResult(
  toolName: string,
  result: unknown,
  opts?: FormatToolResultOptions
): FormattedToolResult {
  const isError = detectIsError(result);
  const rawPage = Number(opts?.page);
  const rawPageSize = Number(opts?.pageSize);
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const pageSize = Number.isFinite(rawPageSize) ? Math.max(1, Math.floor(rawPageSize)) : 20;

  const sections: string[] = [`## ${toolName}`];
  sections.push(isError ? '**Status**: Error' : '**Status**: OK');

  if (result === null || result === undefined) {
    sections.push('', '_No output returned._');
    return { text: sections.join('\n'), isError };
  }

  if (typeof result === 'string' || typeof result === 'number' || typeof result === 'boolean') {
    sections.push('', String(result));
    return { text: sections.join('\n'), isError };
  }

  if (Array.isArray(result)) {
    const total = result.length;
    const start = (page - 1) * pageSize;
    const slice = result.slice(start, start + pageSize);
    const hasMore = start + slice.length < total;
    const nextCursor = hasMore ? `page:${page + 1}` : null;

    sections.push(
      '',
      '### Pagination',
      `- **page**: ${page}`,
      `- **pageSize**: ${pageSize}`,
      `- **total**: ${total}`,
      `- **hasMore**: ${hasMore}`,
      `- **nextCursor**: ${nextCursor ?? 'none'}`,
      '',
      '### Items',
      '```json',
      JSON.stringify(slice, null, 2),
      '```'
    );
    return { text: sections.join('\n'), isError };
  }

  const obj = result as Record<string, unknown>;
  const listKey = LIST_KEYS.find((k) => Array.isArray(obj[k]));

  if (isError && obj.error !== undefined) {
    sections.push('', '### Error', String(obj.error));
  }

  const summaryLines = formatSummaryEntries(obj, listKey);
  if (summaryLines.length > 0) {
    sections.push('', '### Summary', ...summaryLines);
  }

  if (listKey) {
    const list = obj[listKey] as unknown[];
    const total = list.length;
    const start = (page - 1) * pageSize;
    const slice = list.slice(start, start + pageSize);
    const hasMore = start + slice.length < total;
    const nextCursor = hasMore ? `page:${page + 1}` : null;

    sections.push(
      '',
      '### Pagination',
      `- **key**: ${listKey}`,
      `- **page**: ${page}`,
      `- **pageSize**: ${pageSize}`,
      `- **total**: ${total}`,
      `- **hasMore**: ${hasMore}`,
      `- **nextCursor**: ${nextCursor ?? 'none'}`,
      '',
      `### ${listKey}`,
      '```json',
      JSON.stringify(slice, null, 2),
      '```'
    );
  } else {
    sections.push('', '### Data', '```json', JSON.stringify(result, null, 2), '```');
  }

  return { text: sections.join('\n'), isError };
}
