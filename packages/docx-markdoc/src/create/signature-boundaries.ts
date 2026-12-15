import Markdoc from '@markdoc/markdoc';

export function signatureBlockDocument(lines: readonly string[]) {
  // Locate tags with Markdoc, but hide literal lines from its block parser:
  // a fence in the wording must not swallow the closing tag or the next party.
  let inside = false;
  const boundaries = lines.map(line => {
    if (!inside && /^\s*\{%\s*signature-block\s/u.test(line) && line.trimEnd().endsWith('%}')) inside = true;
    else if (/^\s*\{%\s*\/signature-block\s*%\}\s*$/u.test(line)) inside = false;
    else if (inside) return 'text';
    return line;
  });
  return Markdoc.parse(boundaries.join('\n'));
}

export function signatureBlockNodes(lines: readonly string[]) {
  return signatureBlockDocument(lines).children.filter(node => node.tag === 'signature-block');
}
