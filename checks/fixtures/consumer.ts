import { redactJSON, redactText, RedactionLimitError, type JsonValue, type RedactTextOptions, type RedactJSONOptions } from 'redact';

const options: RedactTextOptions = { exactSecrets: ['DEMO_ADEMO_A'], maxInputLength: 16_384 };
const strings = ['DEMO_KEEP', 'password=DEMO_A'];
if (strings.map(redactText)[1] !== 'password=[REDACTED]' || strings.map(redactJSON)[1] !== 'password=[REDACTED]') {
  throw new Error('Incorrect unary callback behavior');
}
const text: string = redactText('DEMO_ADEMO_ADEMO_A PGPASSWORD=DEMO_B; tokenCount=2', options);
if (text !== '[REDACTED] PGPASSWORD=[REDACTED]; tokenCount=2') throw new Error('Incorrect literal or assignment');
if (redactText('Bearer DEMO_HEADER') !== 'Bearer [REDACTED]') throw new Error('Incorrect default behavior');
const message = 'failed: Bearer dem.ode; session-token=DEMO_A; (password=DEMO_B(DEMO_C)).';
if (redactText(message) !== 'failed: Bearer [REDACTED]; session-token=[REDACTED]; (password=[REDACTED]).') {
  throw new Error('Incorrect credential boundaries');
}
const cookies = { '__Host-demo_session': 'DEMO_A', '__Host-demo_signin': 'DEMO_B', '__Host-demo_theme': 'DEMO_KEEP' };
if (JSON.stringify(redactJSON(cookies)) !== '{"__Host-demo_session":"[REDACTED]","__Host-demo_signin":"[REDACTED]","__Host-demo_theme":"DEMO_KEEP"}') {
  throw new Error('Incorrect cookie fields');
}
const jsonOptions: RedactJSONOptions = { ...options, maxDepth: 1 };
const value: JsonValue = redactJSON({ service_api_token: 'DEMO_C', DEMO_ADEMO_A: 'DEMO_ADEMO_A', tokenCount: 2 }, jsonOptions);
if (JSON.stringify(value) !== '{"service_api_token":"[REDACTED]","[REDACTED]":"[REDACTED]","tokenCount":2}') throw new Error('Incorrect JSON');
try {
  redactText('DEMO_A'.padEnd(16_385, 'A'), options);
  throw new Error('Missing length error');
} catch (error) {
  if (!(error instanceof RedactionLimitError && error.message === 'Input exceeds maxInputLength')) throw error;
}
