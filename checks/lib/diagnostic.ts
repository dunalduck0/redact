/** A rule or contract finding with location and remediation, shared by every check. */
export interface Diagnostic {
  readonly rule: string;
  readonly location: string;
  readonly message: string;
  readonly remediation: string;
}

export function location(file: string, line?: number, column?: number): string {
  if (line === undefined) return file;
  return column === undefined ? `${file}:${line}` : `${file}:${line}:${column}`;
}

export function formatDiagnostic(diagnostic: Diagnostic): string {
  return `${diagnostic.rule} ${diagnostic.location}: ${diagnostic.message} Remediation: ${diagnostic.remediation}`;
}
