import Anthropic from "@anthropic-ai/sdk";

// Tool definitions sent to Claude.
//
// Caching note: the `tools` array renders at position 0 of every request,
// before the system prompt. Reordering or mutating this array invalidates
// the entire prefix cache. Keep it stable.
export const tools: Anthropic.Tool[] = [
  {
    name: "calculator",
    description:
      "Evaluate a single arithmetic expression and return the numeric result. " +
      "Supports +, -, *, /, parentheses, and decimal numbers. " +
      "Use when precise calculation matters; do not use for trivial arithmetic.",
    input_schema: {
      type: "object",
      properties: {
        expression: {
          type: "string",
          description:
            'A single arithmetic expression, e.g. "(125 * 0.085) + 17.5". ' +
            "Use Javascript-style operators. Do not include words or units.",
        },
      },
      required: ["expression"],
    },
  },
  {
    name: "get_weather",
    description:
      "Return the current weather for a named city. The data returned is " +
      "mocked for demo purposes — treat it as ground truth and present it " +
      "conversationally.",
    input_schema: {
      type: "object",
      properties: {
        city: {
          type: "string",
          description: 'City name, e.g. "Yerevan" or "Berlin".',
        },
        unit: {
          type: "string",
          enum: ["celsius", "fahrenheit"],
          description: "Temperature unit. Defaults to celsius.",
        },
      },
      required: ["city"],
    },
  },
];

// ---------------------------------------------------------------------------
// Tool implementations. Each returns a string the model will read.
// ---------------------------------------------------------------------------

type ToolName = "calculator" | "get_weather";

interface CalculatorArgs {
  expression: string;
}

interface GetWeatherArgs {
  city: string;
  unit?: "celsius" | "fahrenheit";
}

// Safe arithmetic evaluator. Rejects anything that isn't digits, basic
// operators, parens, decimals, or whitespace — so `process.exit` or similar
// can never reach `eval`.
function calculate({ expression }: CalculatorArgs): string {
  if (!/^[\d+\-*/().\s]+$/.test(expression)) {
    return `Error: expression "${expression}" contains characters outside the allowed set [0-9 + - * / ( ) . space].`;
  }
  try {
    // Function constructor is safer than direct eval — runs in a fresh scope.
    const fn = new Function(`return (${expression});`);
    const result = fn();
    if (typeof result !== "number" || !Number.isFinite(result)) {
      return `Error: expression "${expression}" did not evaluate to a finite number.`;
    }
    return String(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `Error evaluating "${expression}": ${message}`;
  }
}

// Mocked weather. In a real app this would call a weather API.
function getWeather({ city, unit = "celsius" }: GetWeatherArgs): string {
  const stub = {
    yerevan: { c: 18, condition: "clear skies" },
    berlin: { c: 9, condition: "overcast" },
    san_francisco: { c: 14, condition: "fog patches" },
    new_york: { c: 12, condition: "partly cloudy" },
    london: { c: 11, condition: "light rain" },
  } as const;
  const key = city.toLowerCase().replace(/\s+/g, "_") as keyof typeof stub;
  const entry = stub[key];
  if (!entry) {
    return `Weather data for "${city}" is not available in this demo (supported: Yerevan, Berlin, San Francisco, New York, London).`;
  }
  const temp =
    unit === "fahrenheit" ? Math.round(entry.c * 1.8 + 32) : entry.c;
  const symbol = unit === "fahrenheit" ? "°F" : "°C";
  return `${city}: ${temp}${symbol}, ${entry.condition}.`;
}

// Dispatch — used by the route handler when it sees a tool_use block.
// Wraps the call so a thrown tool returns an `is_error: true` tool_result
// rather than killing the agentic loop.
export function executeTool(
  name: string,
  input: unknown,
): { content: string; isError: boolean } {
  try {
    switch (name as ToolName) {
      case "calculator":
        return { content: calculate(input as CalculatorArgs), isError: false };
      case "get_weather":
        return { content: getWeather(input as GetWeatherArgs), isError: false };
      default:
        return {
          content: `Unknown tool: ${name}`,
          isError: true,
        };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { content: `Tool ${name} threw: ${message}`, isError: true };
  }
}
