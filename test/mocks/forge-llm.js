/** Stand-in for @forge/llm: tests decide what the model "answers" (or that it fails). */
export const llmState = { handler: null, calls: 0 };
export async function chat(prompt) {
  llmState.calls += 1;
  if (!llmState.handler) throw new Error('429 FORGE_LLMS_USAGE_QUOTA_EXCEEDED');
  const args = await llmState.handler(prompt);
  return { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: '', tool_calls: [{ id: '1', type: 'function', index: 0, function: { name: 'record_nonconformance', arguments: args } }] } }], usage: { total_tokens: 300 } };
}
