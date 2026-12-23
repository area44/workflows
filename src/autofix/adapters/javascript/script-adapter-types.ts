export interface TokenizerState {
  inSingleQuote: boolean;
  inDoubleQuote: boolean;
  isEscaped: boolean;
}

export interface SplitState extends TokenizerState {
  hasSyntaxError: boolean;
}

export interface CommandInspection {
  tokens: string[];
  hasUnsupportedSyntax: boolean;
  hasRedirection: boolean;
  hasSyntaxError: boolean;
}

export interface TokenizeScanContext {
  inspection: CommandInspection;
  state: TokenizerState;
}

export interface SplitResult {
  commands: string[];
  hasSyntaxError: boolean;
}

export interface ParsedCommandInvocations {
  invocations: string[][];
  hasSyntaxError: boolean;
  /**
   * True when the invocation contains shell constructs the tokenizer cannot safely
   * verify (command substitution, process substitution, backgrounding, redirection,
   * parameter expansion, or unclosed quotes). Consumers must fail closed when this
   * is set; the tokens are still returned for non-security diagnostics.
   */
  hasUnsupportedSyntax: boolean;
}
