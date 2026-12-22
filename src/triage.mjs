import { runAgent, ChatCompletionsCompatibleProvider } from '@future-agi/omega-core';
import { admit } from './policy.mjs';

export async function runTriage(unit, { apiKey, baseURL, model, ...rest } = {}) {
  const key = apiKey || process.env.GEMINI_API_KEY;
  const base = baseURL || rest.baseURL || rest.baseUrl || process.env.NS_TRIAGE_BASE || 'https://generativelanguage.googleapis.com/v1beta/openai';
  const mod = model || process.env.NS_TRIAGE_MODEL || 'gemini-3.5-flash-lite';

  if (!key) {
    return {
      decision: 'ESCALATE',
      reason: 'No API key provided',
      questions: []
    };
  }

  try {
    const providerId = 'gemini/' + mod;
    const provider = new ChatCompletionsCompatibleProvider({
      id: providerId,
      model: mod,
      baseUrl: base,
      apiKey: key
    });

    const spec = {
      name: 'Triage',
      instructions: 'You are a security triage agent for Terraform checks. Return valid JSON with keys: decision (AUTOFIX, PROPOSE, ESCALATE, REFUSE), reason, questions (array of strings).',
      model: providerId,
      tools: []
    };

    const input = `Triage this finding:\nCheck: ${unit.check}\nResource: ${unit.resource}\nFile: ${unit.file}\nCode:\n${unit.code || ''}`;

    const agentResponse = await runAgent(spec, input, { providers: [provider], maxTurns: 1 });

    let text = '';
    if (typeof agentResponse === 'string') {
      text = agentResponse;
    } else if (agentResponse && typeof agentResponse.output === 'string') {
      text = agentResponse.output;
    } else if (agentResponse && typeof agentResponse.text === 'string') {
      text = agentResponse.text;
    } else if (agentResponse && typeof agentResponse.finalOutput === 'string') {
      text = agentResponse.finalOutput;
    } else if (agentResponse && typeof agentResponse.content === 'string') {
      text = agentResponse.content;
    } else {
      text = JSON.stringify(agentResponse);
    }

    let parsed;
    try {
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      parsed = JSON.parse(jsonMatch ? jsonMatch[0] : text);
    } catch (e) {
      return {
        decision: 'ESCALATE',
        reason: 'Failed to parse LLM JSON response: ' + e.message,
        questions: []
      };
    }

    const proposed = parsed.decision || 'ESCALATE';
    const admission = admit(unit.check, proposed);

    return {
      decision: admission.final,
      reason: parsed.reason || 'Triage completed',
      questions: parsed.questions || [],
      admission
    };
  } catch (err) {
    return {
      decision: 'ESCALATE',
      reason: 'Error running agent: ' + err.message,
      questions: []
    };
  }
}

