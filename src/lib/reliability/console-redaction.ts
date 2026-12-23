/**
 * React and Next.js print every error that reaches a boundary with `console.error(error)`, including
 * its message and stack. Those can hold an address or transaction XDR. In production this inline
 * script replaces `console.error` before the framework loads, so errors are reported without details.
 */
export const HIDDEN_ERROR_MESSAGE = "Feyo: an error occurred. Details are hidden to protect account information.";

export function consoleRedactionScript(): string {
  return `(function(){var write=console.error.bind(console);console.error=function(){for(var i=0;i<arguments.length;i++){var v=arguments[i];if((typeof v==="object"&&v!==null)||typeof v==="function"||(typeof v==="string"&&/[GMCST][A-Z2-7]{55}|[A-Za-z0-9+\\/=]{80}|\\n\\s*at |@https?:/.test(v))){write(${JSON.stringify(HIDDEN_ERROR_MESSAGE)});return}}write.apply(null,arguments)}})()`;
}
