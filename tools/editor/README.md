# A2UI Editor / Generator

This is a UI to generate and visualize A2UI responses.

## Prerequisites

1. An OpenRouter API key.
2. [nodejs](https://nodejs.org/en)

## Running

1. Create a `.env` file in your clone of this directory.
2. In the `.env` file place your OpenRouter API Key: `OPENROUTER_API_KEY=<your key>`.
3. Optionally set a model: `OPENROUTER_MODEL=google/gemini-2.5-flash` (this is the default).
4. Install the dependencies: `npm i`
5. Run the dev server: `npm run dev`
6. Open http://localhost:5173/ for the Editor

If you do not have a `.env` file with an OPENROUTER_API_KEY value set the developer
server will not start. It will instead provide you with an error message
requesting that you place an OpenRouter API key in a `.env` file.
