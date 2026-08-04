/**
 * Lexical preprocessing for the code gates.
 *
 * The gates need to reason about *executable* code, not comments and string
 * literals. Counting `expect(` with a naive regex over raw source means a
 * commented-out assertion or the word "expect(" inside an error message reads
 * as real coverage — which is precisely the kind of false green this layer
 * exists to prevent.
 *
 * `blank()` replaces comment and string-literal bodies with spaces of equal
 * length, so every character offset (and therefore every line number) in the
 * blanked source still matches the original.
 *
 * This is deliberately a lexer and not a full TypeScript parse: the gates only
 * need token-level truth, and keeping the dependency surface at zero matters
 * more here than handling every exotic syntax. Where that trade-off could
 * produce a false negative, the gate errs toward reporting.
 */

export interface BlankedSource {
  /**
   * Comments *and* string bodies blanked. This is the view for counting
   * constructs — `expect(` inside an error message must not read as an
   * assertion.
   */
  code: string;
  /**
   * Comments blanked, string literals intact. This is the view for reading
   * literal values, which is what the selector gate needs: it has to compare
   * the actual selector text against the DOM. Same length and same offsets as
   * `code`, so a line number computed on one is valid on the other.
   */
  codeWithStrings: string;
  /** Original source, unchanged. */
  raw: string;
  /** Text of each comment, with its 1-based line. Used to find dead asserts. */
  comments: { line: number; text: string }[];
}

export function blank(raw: string): BlankedSource {
  const out = raw.split('');
  const withStrings = raw.split('');
  const comments: { line: number; text: string }[] = [];
  let i = 0;
  let line = 1;
  const n = raw.length;

  const lineAt = (idx: number) => raw.slice(0, idx).split('\n').length;

  while (i < n) {
    const c = raw[i]!;
    const next = raw[i + 1];

    if (c === '\n') {
      line++;
      i++;
      continue;
    }

    // Line comment
    if (c === '/' && next === '/') {
      const start = i;
      while (i < n && raw[i] !== '\n') {
        out[i] = ' ';
        withStrings[i] = ' ';
        i++;
      }
      comments.push({ line: lineAt(start), text: raw.slice(start, i) });
      continue;
    }

    // Block comment
    if (c === '/' && next === '*') {
      const start = i;
      out[i] = out[i + 1] = ' ';
      withStrings[i] = withStrings[i + 1] = ' ';
      i += 2;
      while (i < n && !(raw[i] === '*' && raw[i + 1] === '/')) {
        if (raw[i] !== '\n') {
          out[i] = ' ';
          withStrings[i] = ' ';
        }
        i++;
      }
      if (i < n) {
        out[i] = out[i + 1] = ' ';
        withStrings[i] = withStrings[i + 1] = ' ';
        i += 2;
      }
      comments.push({ line: lineAt(start), text: raw.slice(start, i) });
      continue;
    }

    // String / template literal. Quotes are kept in both views so the gates can
    // still see that *a* literal was there; only `code` loses the contents.
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      i++; // keep opening quote
      while (i < n) {
        if (raw[i] === '\\') {
          out[i] = ' ';
          if (i + 1 < n) out[i + 1] = ' ';
          i += 2;
          continue;
        }
        if (raw[i] === quote) break;
        if (raw[i] !== '\n') out[i] = ' ';
        i++;
      }
      i++; // keep closing quote
      continue;
    }

    i++;
  }

  return { code: out.join(''), codeWithStrings: withStrings.join(''), raw, comments };
}

/** 1-based line number for a character offset. */
export function lineOf(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) {
    if (source[i] === '\n') line++;
  }
  return line;
}

/**
 * Extracts the argument text of every `fn(` call, balanced across nested
 * parens, plus whatever is chained after the closing paren up to the end of
 * the statement. Used by the assertion gate to inspect both the subject of an
 * `expect(...)` and the matcher applied to it.
 */
export function extractCalls(
  code: string,
  fnName: string,
  opts: { member?: boolean } = {},
): { start: number; args: string; tail: string }[] {
  const results: { start: number; args: string; tail: string }[] = [];
  // `member: true` for methods that are always called on a receiver
  // (`page.getByTestId(...)`), which must allow a leading dot. Bare functions
  // like `expect(` and `test(` must not, or `foo.expect(` would match.
  const lookbehind = opts.member ? '(?<![\\w$])' : '(?<![\\w$.])';
  const re = new RegExp(`${lookbehind}${fnName}\\s*\\(`, 'g');
  let m: RegExpExecArray | null;

  while ((m = re.exec(code)) !== null) {
    const open = code.indexOf('(', m.index);
    let depth = 0;
    let i = open;
    for (; i < code.length; i++) {
      if (code[i] === '(') depth++;
      else if (code[i] === ')') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) break; // unbalanced source; nothing useful left to scan

    const args = code.slice(open + 1, i);
    // Tail = the chained matcher, e.g. `.toBe(1)`. Stop at statement end.
    let j = i + 1;
    let tailDepth = 0;
    for (; j < code.length; j++) {
      const ch = code[j]!;
      if (ch === '(') tailDepth++;
      else if (ch === ')') {
        if (tailDepth === 0) break;
        tailDepth--;
      } else if ((ch === ';' || ch === '\n') && tailDepth === 0) break;
    }
    results.push({ start: m.index, args, tail: code.slice(i + 1, j) });
    re.lastIndex = i + 1;
  }

  return results;
}

/** Normalizes whitespace so two spellings of the same expression compare equal. */
export function normalize(expr: string): string {
  return expr.replace(/\s+/g, ' ').trim();
}
