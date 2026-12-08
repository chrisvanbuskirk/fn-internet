// Only the parts of css-tree the page check uses. These entry points leave out its lexer and the data files that need,
// which a packaged server has no way to load.
declare module 'css-tree/parser' {
  interface ParseError { message: string }
  const parse: (css: string, options: { parseCustomProperty?: boolean; parseValue?: boolean; parseAtrulePrelude?: boolean; parseRulePrelude?: boolean; onParseError?: (error: ParseError) => void }) => unknown;
  export default parse;
}
declare module 'css-tree/walker' {
  interface Place { declaration: { property: string } | null }
  const walk: (ast: unknown, visit: (this: Place, node: { type: string; name?: string; property?: string; value?: unknown }) => void) => void;
  export default walk;
}
declare module 'css-tree/generator' {
  const generate: (ast: unknown) => string;
  export default generate;
}
