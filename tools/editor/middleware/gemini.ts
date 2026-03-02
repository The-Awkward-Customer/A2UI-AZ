/*
 Copyright 2025 Google LLC

 Licensed under the Apache License, Version 2.0 (the "License");
 you may not use this file except in compliance with the License.
 You may obtain a copy of the License at

      https://www.apache.org/licenses/LICENSE-2.0

 Unless required by applicable law or agreed to in writing, software
 distributed under the License is distributed on an "AS IS" BASIS,
 WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 See the License for the specific language governing permissions and
 limitations under the License.
 */

import { IncomingMessage, ServerResponse } from "http";
import { Plugin, ViteDevServer } from "vite";
import { v0_8 } from "@a2ui/lit";
import { createA2UIPrompt, createImageParsePrompt } from "./prompts";

// TODO: Reenable.
// import ServerToClientMessage from "../schemas/a2ui-message.js";

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";

let catalog: v0_8.Types.ClientCapabilitiesDynamic | null = null;

interface OpenRouterResponse {
  choices: Array<{
    message: {
      content: string;
    };
  }>;
}

type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

async function generateContent(
  systemInstruction: string,
  prompt: { role: string; parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> }
): Promise<string> {
  const model = process.env.OPENROUTER_MODEL ?? "google/gemini-2.5-flash";

  const contentParts: ContentPart[] = prompt.parts.map((part) => {
    if (part.inlineData) {
      return {
        type: "image_url" as const,
        image_url: {
          url: `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`,
        },
      };
    }
    return { type: "text" as const, text: part.text ?? "" };
  });

  const response = await fetch(OPENROUTER_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: contentParts },
      ],
    }),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(
      `OpenRouter API error (${response.status}): ${errorBody}`
    );
  }

  const data = (await response.json()) as OpenRouterResponse;
  if (!data.choices?.length || !data.choices[0].message?.content) {
    throw new Error(`Unexpected OpenRouter response: ${JSON.stringify(data)}`);
  }
  return data.choices[0].message.content;
}

export const plugin = (): Plugin => {
  if (!process.env.OPENROUTER_API_KEY) {
    throw new Error(
      "No OPENROUTER_API_KEY environment variable; add one to .env"
    );
  }

  return {
    name: "custom-openrouter-handler",
    configureServer(server: ViteDevServer) {
      server.middlewares.use(
        "/a2ui",
        async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
          if (req.method === "POST") {
            let contents = "";

            req.on("data", (chunk) => {
              contents += chunk.toString();
            });

            req.on("end", async () => {
              try {
                const payload = JSON.parse(
                  contents
                ) as v0_8.Types.A2UIClientEventMessage;
                if (payload.clientUiCapabilities || payload.userAction) {
                  if (payload.clientUiCapabilities) {
                    if ("dynamicCatalog" in payload.clientUiCapabilities) {
                      catalog = payload.clientUiCapabilities.dynamicCatalog;

                      res.statusCode = 200;
                      res.setHeader("Content-Type", "application/json");
                      res.end(
                        JSON.stringify({
                          role: "model",
                          parts: [{ text: "Dynamic Catalog Received" }],
                        })
                      );
                      return;
                    }
                  } else if (payload.userAction) {
                    // TODO: Handle user actions.
                    return;
                  }
                } else {
                  // Other payload - assume this is a user request.
                  if (!payload.request || !catalog) {
                    res.statusCode = 400;
                    res.setHeader("Content-Type", "application/json");
                    res.end(
                      JSON.stringify({
                        error: `Invalid message - No payload or catalog`,
                      })
                    );
                    return;
                  }

                  if (v0_8.Data.Guards.isObject(payload.request)) {
                    const request = payload.request as {
                      imageData?: string;
                      instructions: string;
                    };

                    let imageDescription = "";
                    if (
                      request.imageData &&
                      request.imageData.startsWith("data:")
                    ) {
                      const mimeType = /data:(.*);/
                        .exec(request.imageData)
                        ?.at(1);
                      if (!mimeType) {
                        throw new Error("Invalid inline data");
                      }
                      const data = request.imageData.substring(
                        `data:${mimeType};base64,`.length
                      );
                      const contentPart = {
                        inlineData: {
                          mimeType,
                          data,
                        },
                      };

                      const prompt = createImageParsePrompt(
                        catalog,
                        contentPart
                      );
                      imageDescription = await generateContent(
                        `You are working as part of an AI system, so no chit-chat and
                        no explaining what you're doing and why.DO NOT start with
                        "Okay", or "Alright" or any preambles. Just the output,
                        please.`,
                        prompt
                      );
                    }

                    const prompt = createA2UIPrompt(
                      catalog,
                      imageDescription,
                      request.instructions
                    );

                    const systemInstruction = `Please return a valid array
                        necessary to satisfy the user request. If no data is
                        provided create some. If there are any URLs you must
                        make them absolute and begin with a /.

                        Nothing should ever be loaded from a remote source.

                        You are working as part of an AI system, so no chit-chat and
                        no explaining what you're doing and why.DO NOT start with
                        "Okay", or "Alright" or any preambles. Just the output,
                        please.

                        ULTRA IMPORTANT: *Just* return the A2UI Protocol
                        Message object, do not wrap it in markdown. Just the object
                        please, nothing else!`;

                    const MAX_RETRIES = 2;
                    let responseText = "";
                    let lastError: unknown;

                    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
                      try {
                        responseText = await generateContent(
                          systemInstruction,
                          prompt
                        );
                        console.log(
                          `[OpenRouter] Response (attempt ${attempt + 1}):`,
                          responseText.substring(0, 500)
                        );
                        // Validate that the response is parseable JSON
                        JSON.parse(responseText);
                        lastError = undefined;
                        break;
                      } catch (e) {
                        lastError = e;
                        if (attempt < MAX_RETRIES) {
                          console.warn(
                            `[OpenRouter] Attempt ${attempt + 1} failed, retrying:`,
                            e
                          );
                        }
                      }
                    }

                    if (lastError) {
                      throw lastError;
                    }

                    res.statusCode = 200;
                    res.setHeader("Content-Type", "application/json");
                    res.end(
                      JSON.stringify({
                        role: "model",
                        parts: [{ text: responseText }],
                      })
                    );
                  } else {
                    throw new Error("Expected request to be an object");
                  }
                }
              } catch (err) {
                res.statusCode = 400;
                res.setHeader("Content-Type", "application/json");
                res.end(
                  JSON.stringify({
                    error: `Invalid message - ${err}`,
                  })
                );
              }
            });

            return;
          } else {
            next();
          }
        }
      );
    },
  };
};
