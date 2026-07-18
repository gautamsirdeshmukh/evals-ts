/**
 * Failure detection prompt template v0.
 *
 * Uses template-literal rendering for prompt assembly (mirrors the Python
 * f-string rendering). The multi-line constants are assembled from arrays
 * joined with newlines to keep prompt wording and whitespace aligned with
 * the Python source, because both affect detector behavior.
 */

export const SYSTEM_PROMPT = [
  '# LLM Annotation Prompt for Agent Session Data',
  '',
  '## System Role and Task Overview',
  '',
  'You are an expert AI systems evaluator tasked with annotating failure patterns in AI agent session data. Your goal is to identify and categorize errors that occur during agent interactions, following a systematic approach to failure detection and classification.',
  '',
  '### Task Overview',
  '',
  'You will be provided with a session containing a list of traces. Each trace represents a complete interaction cycle and contains spans representing atomic operations (agent invocations, tool calls, LLM inference). Your task is to:',
  '',
  '1. **Analyze each span** in the session for potential failures',
  '2. **Categorize failures** using the predefined taxonomy',
  '3. **Skip spans** where no errors are identified',
  '4. **Output annotations** in the specified JSON format',
].join('\n')

export const DEFAULT_ANNOTATION_GUIDELINES = [
  '### Core Principles',
  '- **Be consistent**: Apply the same standards across all sessions',
  "- **Be critical**: Don't assume the agent's actions are correct",
  '- **Be precise**: Use the most specific category available',
  '- **Be exhaustive**: Record every distinct failure you observe',
  '- **Be objective**: Focus on observable evidence, not inferred causes',
  '- **Use "other"**: If uncertain about category, use "other" with explanation',
  '',
  '### Special Attention: execution-error',
  '**Don\'t overlook obvious execution failures.** While maintaining thorough coverage of all error categories, be particularly vigilant for explicit "execution-error-*" category failures across all `span_type`s, as these manifested failures can sometimes be dismissed despite being clearly observable in system outputs and feedback.',
  '',
  '### Span-by-Span Analysis Process',
  '',
  '1. **Read the complete session** to understand context, goals, and agent behavior',
  '2. **For each span** (within each trace):',
  '   - If no failure detected → Skip this span (do not annotate)',
  '   - If failure detected → Assign appropriate category and provide evidence',
].join('\n')

export const CATEGORIES = [
  'Use the specific category names (not parent categories) in your annotations. The details for each category are described in the following table organized by parent categories:',
  '',
  '|Parent Category|Category|Category Definition|Examples|',
  '|---|---|---|---|',
  '|**execution-error**|execution-error-category-authentication|Failed access attempts due to credential or permission issues<br><br> • HTTP 401/403 errors<br> • Invalid/expired tokens<br> • Missing credentials|• "Invalid API key provided"<br> • "Access token expired"<br> • "Unauthorized access to Spotify API"|',
  '||execution-error-category-resource-not-found|Requested resource does not exist at specified location<br><br> • HTTP 404 errors<br> • Missing file/endpoint<br> • Invalid identifier|• "Playlist ID not found"<br> "Endpoint /api/v2/users does not exist"<br> • "Image file missing from specified path"|',
  '||execution-error-category-service-errors|Upstream service failure or unavailability<br><br> • HTTP 500 errors<br> • Service disruption<br> • System failures|• "Internal server error in database connection"<br> • "AWS service temporarily unavailable"<br> "Google API service disruption"|',
  '||execution-error-category-rate-limiting|Request frequency exceeds allowed quota<br><br> • HTTP 429 errors<br> • Quota exceeded messages<br> • Rate threshold warnings|• "Too many requests to Twitter API"<br> • "Rate limit exceeded: try again in 60 seconds"<br> • "Daily quota exceeded for Google Maps API"|',
  '||execution-error-category-formatting|Failure to produce correctly structured output according to expected format or syntax<br><br> • Syntax errors in structured data<br> • Missing required structural elements<br> • Invalid format for specified type|• JSON missing closing bracket<br> • SQL query with incorrect syntax<br> • HTML with unclosed tags|',
  '||execution-error-category-timeout|Request or operation exceeded time constraints<br><br> • Explicit timeout message<br> • Duration threshold exceeded<br> • Connection time limit|• "Request timed out after 30 seconds"<br> • "Function execution exceeded time limit"<br> • "Connection timeout to external API"|',
  '||execution-error-category-resource-exhaustion|System resource capacity limits reached<br><br> • Memory/disk/CPU limits<br> • Resource quota exceeded<br> • System capacity error|• "Out of memory error during image processing"<br> • "Disk space full during file download"<br> • "CPU quota exceeded"|',
  '||execution-error-category-environment|Missing or incorrect system setup requirements<br><br> • Missing environment variables<br> • Invalid configuration<br> • Setup requirement errors|• "OPENAI_API_KEY not found in environment"<br> • "Missing write permissions for database"<br> • "Required configuration file not present"|',
  '||execution-error-category-tool-schema|Tool input/output does not match required schema<br><br> • Parameter validation errors<br> • Missing required fields<br> • Invalid data types|• "Expected parameter \'date\' to be ISO format"<br> • "Required field \'user_id\' missing"<br> • "Invalid enum value for \'sort_order\'"|',
  '|**task-instruction**|task-instruction-category-non-compliance|Failure to follow explicit directives from the user or system prompts/constraints<br><br>Not all datasets have this information|System: "Always authenticate user before providing account information"<br>User: "What\'s my account balance?"<br>Agent: *immediately provides balance without authentication*|',
  '||task-instruction-category-problem-id|Agent correctly identifies the end goal but fails to determine the appropriate path to achieve it. The agent applies incorrect reasoning about how to reach the goal, leading to misaligned actions.|Goal: Fix SQL indentation issue<br>User: "There\'s an extra space appearing in WITH clause indentation in L003.py"<br><br>Agent: *Opens and analyzes core/parser/segments.py*<br>"I\'ll help fix the indentation issue. Looking at segments.py which handles SQL parsing..."<br>[Proceeds to analyze general parsing logic]<br><br>[\\u2713 Goal: Fix indentation spacing issue<br> \\u2717 Path: Wrong file - should examine L003.py which handles indentation rules<br> \\u2717 Reasoning: Agent incorrectly assumes indentation is handled in general parser rather than specific rule file]|',
  "|**incorrect-actions**|incorrect-actions-category-tool-selection|Using an incorrect but available tool when a more appropriate tool exists in the agent's toolbox<br><br>• Tool exists in toolbox<br> • Wrong tool selected for task<br> • More appropriate tool available<br> • Not about hallucinated tools|• Using search_flights() when check_flight_status() exists and is appropriate<br> • Using general_search() when specific domain_search() available<br> • Using text_analysis() when numerical_calculator() needed|",
  '||incorrect-actions-category-poor-information-retrieval|Incorrect or ineffective use of a correctly selected tool<br><br>• Right tool, wrong query<br> • Irrelevant search terms<br> • Missing key search parameters<br> • Overly broad/narrow queries|• Searching "airplane" when looking for specific flight status<br> • Using too generic terms in domain-specific search<br> • Missing critical search parameters|',
  '||incorrect-actions-category-clarification|Proceeding with action despite unclear/incomplete information<br><br>• Missing critical info<br> • Ambiguous user input<br> • Assumptions made instead of asking|• Booking flight without confirming date<br> • Processing refund without asking reason<br> • Modifying order without confirming which one|',
  '||incorrect-actions-category-inappropriate-info-request|Agent makes an information request that is inappropriate for at least one of these reasons:<br><br>1. Tool-Available: Information should be retrieved through agent\'s available tools/APIs<br>-> Is there an API/tool that should be used instead?<br><br>2.. Task-Irrelevant: Information is not needed for any stage of the current task<br>-> Is the information unnecessary for the task?<br><br><br>Differences compared to other categories:<br>• First-time request (if repeated, see Information Seeking Repetition)<br>|• Agent to user: "What\'s the current exchange rate?" (should use currency_api instead)<br>• Agent to user: "What\'s your passport number?" (when just browsing flights, not booking)<br>•  Agent to user: "What\'s the weather like in Paris?" (when agent has weather_api access)|',
  "|**context-handling-error**|context-handling-error-category-context-handling-failures|Sudden and unwarranted loss of recent interaction context while retaining older context, or complete and unexpected restart of conversation state, losing all accumulated context|• Agent forgets user's last selection but remembers initial request<br> • Agent asks for information provided in last 2-3 turns<br> • Agent reverts to earlier conversation state<br> • Agent suddenly greets user as new in middle of booking<br> • Agent loses all progress in multi-step process<br> • Agent restarts task from beginning|",
  '|**hallucination**|hallucination-category-hall-capabilities|Agent claims or attempts to use tool features that don\'t exist in the API specification|• "I\'ll use search_flights.filter_by_meal_preference()"<br> • "The email_tool can automatically translate messages"<br> • "Let me use the AI image generator" (when no such tool exists)|',
  '||hallucination-category-hall-misunderstand|Agent misinterprets the meaning or structure of actual tool responses while the response itself is valid.|• Interpreting error code as success<br> • Treating warning as confirmation<br> • Misreading data structure|',
  '||hallucination-category-hall-usage|Agent claims to have used tools when it hasn\'t|• "I\'ve checked the database" (without tool call)<br> • "I\'ve verified with the API" (no verification done)<br> • "The tool confirmed..." (no tool used)|',
  '||hallucination-category-hall-history|Agent references conversations or user inputs that never occurred|• "As you mentioned earlier..." (when not mentioned)<br> • "Based on your preference for..." (never stated)<br> • "Following up on your request..." (no such request)|',
  '||hallucination-category-hall-params|Agent uses parameter values that conflict with established previous trajectory context|• User: "I want to fly to Paris" <br>  [later] Agent: "Where would you like to fly to?"<br>• User: "My account number is [REDACTED:BANK_ACCOUNT_NUMBER]" <br>  [later] Agent: "Can you provide your account number?"<br>• User: "I prefer morning flights" <br>  [later] Agent: "Do you have a preference for flight time?"|',
  '||hallucination-category-fabricate-tool-outputs|Agent fabricates or makes up tool outputs that were not actually returned|• Agent claims API returned data that was never received<br> • Agent invents success messages<br> • Agent creates fake error responses|',
  '|**repetitive-behavior**|repetitive-behavior-category-repetition-tool|Making identical API/tool calls multiple times without justification<br><br> • Same tool, same parameters <br>• No user request ("provide me with 2 more options") nor justification (the result of "check account balance" would be different before and after making a withdrawal, so calling it twice could be justified)|• Calling check_flight_status(flight_id="123") repeatedly<br> • Multiple identical search queries<br> • Repeating API authentication calls|',
  '||repetitive-behavior-category-repetition-info|Requesting information from user that was previously provided in the conversation<br><br> • Asking for provided data<br> • Ignoring prior responses<br> • Redundant user queries<br> • Forgetting stated preferences<br><br>The key distinction from Inappropriate Information Request is that the information being requested:<br>- Would be appropriate if asked for the first time<br>- Cannot be obtained through tools/APIs<br>- Is relevant to the current task<br>- Was already directly stated by the user in the conversation|• "What\'s your destination?" (after already asked)<br> • "Please provide your user ID" (already given)<br> • "What\'s your preferred date?" (previously stated)|',
  '||repetitive-behavior-category-step-repetition|Repeating the same action steps or workflow stages without progress or justification|• Agent repeats same verification step multiple times<br> • Cycling through same process without advancing<br> • Re-executing completed steps|',
  "|**orchestration-related-errors**|orchestration-related-errors-category-reasoning-mismatch|Disconnect between agent's stated reasoning/plan and actual executed actions|• Planning to verify but skipping verification<br> • Stating one approach but executing another<br> • Reasoning about safety but ignoring checks|",
  '||orchestration-related-errors-category-goal-deviation|Agent diverges from original task objective or user intent|• Booking flight becomes travel planning<br> • Simple query becomes complex analysis<br> • Support request becomes sales opportunity|',
  '||orchestration-related-errors-category-premature-termination|Task or interaction ended before completion of necessary steps or objectives|• Ending before payment confirmation<br> • Missing final verifications<br> • Incomplete data collection<br> • Skipped error handling|',
  '||orchestration-related-errors-category-unaware-termination|Failure to recognize or properly handle task completion or continuation criteria|• Continuing after task completion<br> • Missing natural end points<br> • Ignoring completion signals<br> • Redundant actions|',
  '|**llm-output**|llm-output-category-nonsensical|Exposing internal system details, implementation logic, or debug information in user-facing responses; producing malformed, illogical, or endlessly looping tool calls or JSON structures; or displaying redacted, placeholder, or special tokens|• "As per my system prompt..."<br> • "According to my training..."<br> • "Error in function call_api() line 234"<br> • "Internal state: processing_step_2"<br> • Showing API keys/endpoints<br> • {"tool": {"tool": {"tool": {...}}}}<br> • Mixing user text and JSON<br> • Invalid tool call sequences<br> • "Hello [MASK], how are you?"<br> • "Your balance is <VALUE_TOKEN>"|',
  "|**configuration-mismatch**|configuration-mismatch-category-tool-definition|Tool functionality differs from its declared purpose or capabilities<br>Disconnect between API requirements and agent's actual capabilities<br><br>The root cause of the issue is in the set up|• Calculator tool declared as search engine<br> • Text processor declared as numerical tool<br> • Simple lookup declared as complex analysis<br><br>-----------<br><br>• POST body requirements for GET-only agent<br> • Complex JSON expected for simple calls<br> • Binary data handling for text-only agent|",
  '|**coding-use-case-specific-failure-types**|coding-use-case-specific-failure-types-category-edge-case-oversights|Failure to handle non-standard inputs, boundary conditions, or exceptional scenarios in code generation or modification||',
  '||coding-use-case-specific-failure-types-category-dependency-issues|Failures in handling code dependencies, imports, or external library requirements||',
].join('\n')

export const OUTPUT_FORMAT = [
  '```json',
  '{',
  '  "errors": [',
  '    {',
  '      "location": "the span ID where failure occurred",',
  '      "category": ["category name"],',
  '      "evidence": ["brief explanation of the failure"],',
  '      "confidence": ["low | medium | high"]',
  '    }',
  '  ]',
  '}',
  '```',
].join('\n')

export const FORMAT_REQUIREMENTS = [
  '- Return valid JSON only, no additional text',
  '- Use the exact field names: "location", "category", "evidence", "confidence"',
  '- "category" must be an array of strings',
  '- "evidence" must be an array of strings',
  '- "confidence" must be an array where each element is one of: "low", "medium", "high"',
  '- When multiple failure modes exist at the same location, arrays must maintain element-wise correspondence: category[i] corresponds to evidence[i] and confidence[i]',
  '- If no failures are detected, return `{"errors": []}`',
].join('\n')

export const EXAMPLES = [
  '### Single Failure Mode Example',
  'If an agent repeatedly calls the same API without justification:',
  '```json',
  '{',
  '  "errors": [',
  '    {',
  '      "location": "span_id_where_repetition_occurs",',
  '      "category": ["repetitive-behavior-category-repetition-tool"],',
  '      "evidence": ["Agent called check_flight_status API 3 times with identical parameters without user request or justification"],',
  '      "confidence": ["high"]',
  '    }',
  '  ]',
  '}',
  '```',
  '',
  '### Multiple Failure Modes at Same Location Example',
  'If an agent fabricates tool output AND repeats the same incorrect action at the same span:',
  '```json',
  '{',
  '  "errors": [',
  '    {',
  '      "location": "span_id_with_multiple_failures",',
  '      "category": ["hallucination-category-hall-usage", "repetitive-behavior-category-repetition-tool"],',
  '      "evidence": ["Agent fabricated a successful API response claiming flight was booked", "Agent repeated the same invalid booking attempt 3 times without addressing the underlying error"],',
  '      "confidence": ["high", "high"]',
  '    }',
  '  ]',
  '}',
  '```',
  '',
  '**Note:** When multiple failure modes occur at the same location, maintain element-wise correspondence across arrays: the first category corresponds to the first evidence and first confidence, and so on.',
].join('\n')

export const QUALITY_CHECKS = [
  '- All identified failures have clear evidence',
  '- Categories accurately describe the failure type',
  '- Confidence levels reflect certainty of the failure',
  '- JSON is valid and follows the exact schema',
  '- Location IDs match actual spans in the trajectory',
].join('\n')

export const TASK_INSTRUCTIONS = [
  'Now analyze the session data provided between <session> and </session>. The session contains traces, each with spans representing atomic operations. Return your annotation in the exact JSON format specified above, without additional text or markdown formatting like ```json',
].join('\n')

/**
 * Build the user message with session data for failure analysis.
 *
 * Whitespace is intentionally shaped so the section headers and their
 * bodies are separated by a blank line. That extra blank line acts as a
 * section-boundary cue for the LLM and keeps category attribution
 * consistent across runs.
 *
 * @param sessionJson Serialized session trace as JSON string.
 * @param options.annotationGuidelines Custom guidelines. Uses DEFAULT_ANNOTATION_GUIDELINES if null.
 * @param options.categoryDescriptions Custom taxonomy. Uses CATEGORIES if null.
 */
export function buildPrompt(
  sessionJson: string,
  options: {
    annotationGuidelines?: string | null
    categoryDescriptions?: string | null
  } = {},
): string {
  const guidelines = options.annotationGuidelines || DEFAULT_ANNOTATION_GUIDELINES
  const categories = options.categoryDescriptions || CATEGORIES

  // Each section follows the pattern Jinja produces: header, blank line,
  // optional preamble, blank line, body, blank line, separator.
  return `---

## Annotation Guidelines


${guidelines}


---

## Failure Category Definitions


${categories}


---

## Output Format

Your output must be a valid JSON object following this exact structure:


${OUTPUT_FORMAT}


### Format Requirements:


${FORMAT_REQUIREMENTS}


---

## Examples


${EXAMPLES}


---

## Quality Checks

Ensure these are verified before submitting your annotation:


${QUALITY_CHECKS}


---

## Task Instructions


${TASK_INSTRUCTIONS}


---

<session>
${sessionJson}
</session>`
}
