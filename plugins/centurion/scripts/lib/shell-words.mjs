/**
 * Splits a Bash command line into its simple commands, without evaluating any of it (WO-861). It covers what
 * is needed to read a `git commit`: quoting, heredocs, redirections, `;`/`&&`/`|` and subshells. A part that
 * only the shell could resolve (`$VAR`, `$(...)`, backticks) marks its word as `dynamic`, and the word keeps
 * the literal text around it. Throws on an unterminated quote, substitution or heredoc.
 */

/** `"$(cat <<'EOF' ... EOF)"`, the usual way an agent passes a multi-line message: its value is literal. */
const CAT_HEREDOC = /\$\(\s*cat\s*<<(-?)[ \t]*(['"]?)([A-Za-z_]\w*)\2[ \t]*\n/y;
const ANSI_ESCAPES = { n: '\n', t: '\t', r: '\r' };
const WORD_END = ' \t\n;&|()<>';

/** The body of the heredoc starting at `from`, and the index just past its terminator line. */
function readHeredoc(source, from, { delimiter, stripTabs }) {
  const lines = [];
  for (let start = from; start < source.length; ) {
    const newline = source.indexOf('\n', start);
    const end = newline === -1 ? source.length : newline;
    const line = stripTabs ? source.slice(start, end).replace(/^\t+/, '') : source.slice(start, end);
    if (line === delimiter) return { text: lines.join('\n'), end };
    lines.push(line);
    start = end + 1;
  }
  throw new Error('unterminated heredoc');
}

/** The index of the quote closing the one at `open`; `escapes` allows `\` to protect it. */
function closingQuote(source, open, quote, escapes) {
  for (let i = open + 1; i < source.length; i += 1) {
    if (escapes && source[i] === '\\') i += 1;
    else if (source[i] === quote) return i;
  }
  throw new Error('unterminated quote');
}

/** The index of the `)` closing the `(` at `open`. */
function closingParen(source, open) {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const char = source[i];
    if (char === '\\') i += 1;
    else if (char === "'") i = closingQuote(source, i, "'", false);
    else if (char === '"' || char === '`') i = closingQuote(source, i, char, true);
    else if (char === '(') depth += 1;
    else if (char === ')' && --depth === 0) return i;
  }
  throw new Error('unterminated substitution');
}

/** Reads the `$...` or backtick expansion at `i` into `word`; returns the index of its last character. */
function readExpansion(source, i, word) {
  if (source[i] === '`') {
    word.dynamic = true;
    return closingQuote(source, i, '`', true);
  }
  CAT_HEREDOC.lastIndex = i;
  const cat = CAT_HEREDOC.exec(source);
  if (cat) {
    const [opening, dash, quote, delimiter] = cat;
    const body = readHeredoc(source, i + opening.length, { delimiter, stripTabs: dash === '-' });
    const close = /\s*\)/y;
    close.lastIndex = body.end;
    if (close.exec(source)) {
      word.value += body.text;
      if (quote === '' && /[$`]/.test(body.text)) word.dynamic = true;
      return close.lastIndex - 1;
    }
  }
  const next = source[i + 1] ?? '';
  if (next === '(') {
    word.dynamic = true;
    return closingParen(source, i + 1);
  }
  const variable = /\{[^}]*\}|[A-Za-z_]\w*|[0-9@*#?$!-]/y;
  variable.lastIndex = i + 1;
  if (variable.exec(source)) {
    word.dynamic = true;
    return variable.lastIndex - 1;
  }
  word.value += '$';
  return i;
}

function readDoubleQuoted(source, open, word) {
  for (let i = open + 1; i < source.length; i += 1) {
    const char = source[i];
    if (char === '"') return i;
    if (char === '\\' && '"\\$`\n'.includes(source[i + 1] ?? '')) {
      i += 1;
      if (source[i] !== '\n') word.value += source[i];
    } else if (char === '$' || char === '`') i = readExpansion(source, i, word);
    else word.value += char;
  }
  throw new Error('unterminated quote');
}

/** One word starting at `i`, and the index just past it. */
function readWord(source, start) {
  const word = { value: '', dynamic: false };
  let i = start;
  for (; i < source.length && !WORD_END.includes(source[i]); i += 1) {
    const char = source[i];
    if (char === '\\') {
      i += 1;
      if (source[i] !== '\n') word.value += source[i] ?? '';
    } else if (char === "'") {
      const close = closingQuote(source, i, "'", false);
      word.value += source.slice(i + 1, close);
      i = close;
    } else if (char === '"') i = readDoubleQuoted(source, i, word);
    else if (char === '$' && source[i + 1] === "'") {
      const close = closingQuote(source, i + 1, "'", true);
      word.value += source.slice(i + 2, close).replace(/\\(.)/g, (_, escaped) => ANSI_ESCAPES[escaped] ?? escaped);
      i = close;
    } else if (char === '$' || char === '`') i = readExpansion(source, i, word);
    else word.value += char;
  }
  return { word, end: i };
}

/**
 * `[{ type: 'open' | 'close' } | { type: 'command', words, redirects, stdin }]`. `words` and `redirects` hold
 * `{ value, dynamic }`; `stdin` is such a value (heredoc or here-string), `'pipe'`, `'file'` or undefined.
 */
export function parseCommands(source) {
  const nodes = [];
  const heredocs = [];
  let command;
  let redirect;
  let piped = false;

  const current = () => (command ??= { type: 'command', words: [], redirects: [], stdin: piped ? 'pipe' : undefined });
  const finish = () => {
    if (command) nodes.push(command);
    command = undefined;
    redirect = undefined;
  };

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (char === ' ' || char === '\t') continue;
    if (char === '\\' && source[i + 1] === '\n') {
      i += 1;
    } else if (char === '#') {
      const newline = source.indexOf('\n', i);
      i = (newline === -1 ? source.length : newline) - 1;
    } else if (char === '\n') {
      finish();
      piped = false;
      for (const heredoc of heredocs.splice(0)) {
        const body = readHeredoc(source, i + 1, heredoc);
        heredoc.command.stdin = { value: body.text, dynamic: !heredoc.quoted && /[$`]/.test(body.text) };
        i = body.end;
      }
    } else if ((char === '<' || char === '>') && source[i + 1] === '(') {
      current().words.push({ value: '', dynamic: true });
      i = closingParen(source, i + 1);
    } else if (char === '<' || char === '>' || (char === '&' && source[i + 1] === '>')) {
      const operator = /<<<|<<-?|&>>?|[<>][<>&|]*/y;
      operator.lastIndex = i;
      redirect = operator.exec(source)[0];
      i = operator.lastIndex - 1;
      current();
    } else if (';&|()'.includes(char)) {
      finish();
      piped = char === '|' && source[i + 1] !== '|' && source[i - 1] !== '|';
      if (char === '(') nodes.push({ type: 'open' });
      if (char === ')') nodes.push({ type: 'close' });
    } else {
      const { word, end } = readWord(source, i);
      const raw = source.slice(i, end);
      i = end - 1;
      // The `2` of `2>file` is a file descriptor, not an argument.
      if (/^\d+$/.test(word.value) && (source[end] === '<' || source[end] === '>')) continue;
      if (redirect === '<<' || redirect === '<<-') {
        heredocs.push({ command: current(), delimiter: word.value, stripTabs: redirect === '<<-', quoted: /['"\\]/.test(raw) });
      } else if (redirect === '<<<') current().stdin = word;
      else if (redirect) {
        if (redirect.startsWith('<')) current().stdin = 'file';
        current().redirects.push(word);
      } else current().words.push(word);
      redirect = undefined;
    }
  }
  finish();
  if (heredocs.length > 0) throw new Error('unterminated heredoc');
  return nodes;
}
