/**
 * The one way a screen is parsed (WO-921). A screen is untrusted and up to 1 MB, parse5 does quadratic work
 * on some shapes of markup (deep nesting, foster parenting, thousands of attributes), and it runs on the
 * server's only thread: such a screen is refused as soon as it shows that shape.
 */
import { Parser, type DefaultTreeAdapterMap, type DefaultTreeAdapterTypes, defaultTreeAdapter } from 'parse5';

export const DESIGN_MARKUP_LIMITS = {
  maxDepth: 512,
  maxElements: 20_000,
  /** Nodes moved out of a table, each of which rescans its siblings. */
  maxFostered: 4_000,
  maxAttributesPerTag: 256,
  /** `<html>` and `<body>` collect the attributes of every repetition of their tag. */
  maxRootAttributes: 64,
  /** What the elements may carry in attributes beyond what the source spells out. */
  maxCopiedAttributeChars: 256 * 1024,
} as const;

export class DesignTooComplexError extends Error {
  constructor() {
    super('the screen has too many elements, attributes or levels of nesting');
    this.name = 'DesignTooComplexError';
  }
}

/** The tokenizer has no hook for attributes, and its duplicate check is what goes quadratic; pinned version,
 * and `tests/unit/design-parse.test.ts` fails if an upgrade renames this. */
interface AttributeHook {
  _leaveAttrName(): void;
  currentToken: { tagName: string; attrs: unknown[] };
}

export function parseDesignHtml(source: string, { sourceCodeLocationInfo = false } = {}): DefaultTreeAdapterTypes.Document {
  let elements = 0;
  let rootAttributes = 0;
  let fostered = 0;
  // An unclosed `<b style=…>` is opened again in every paragraph after it, attributes and all: a few
  // hundred kilobytes of source become gigabytes of tree for whoever walks or writes it.
  let attributeChars = source.length + DESIGN_MARKUP_LIMITS.maxCopiedAttributeChars;
  const refuse = () => {
    throw new DesignTooComplexError();
  };
  const parser: Parser<DefaultTreeAdapterMap> = new Parser<DefaultTreeAdapterMap>({
    sourceCodeLocationInfo,
    treeAdapter: {
      ...defaultTreeAdapter,
      createElement: (...args) => {
        if (++elements > DESIGN_MARKUP_LIMITS.maxElements) refuse();
        for (const { name, value } of args[2]) attributeChars -= name.length + value.length;
        if (attributeChars < 0) refuse();
        return defaultTreeAdapter.createElement(...args);
      },
      insertBefore: (parent, node, reference) => {
        if (++fostered > DESIGN_MARKUP_LIMITS.maxFostered) refuse();
        defaultTreeAdapter.insertBefore(parent, node, reference);
      },
      insertTextBefore: (parent, text, reference) => {
        if (++fostered > DESIGN_MARKUP_LIMITS.maxFostered) refuse();
        defaultTreeAdapter.insertTextBefore(parent, text, reference);
      },
      onItemPush: () => {
        if (parser.openElements.stackTop >= DESIGN_MARKUP_LIMITS.maxDepth) refuse();
      },
    },
  });
  const tokenizer = parser.tokenizer as unknown as AttributeHook;
  const leaveAttributeName = tokenizer._leaveAttrName;
  tokenizer._leaveAttrName = function (this: AttributeHook) {
    const { tagName, attrs } = this.currentToken;
    if (attrs.length >= DESIGN_MARKUP_LIMITS.maxAttributesPerTag) refuse();
    if ((tagName === 'body' || tagName === 'html') && ++rootAttributes > DESIGN_MARKUP_LIMITS.maxRootAttributes) refuse();
    leaveAttributeName.call(this);
  };
  parser.tokenizer.write(source, true);
  return parser.document;
}
