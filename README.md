# Hackathon Backend (Whisper transcription + AI analysis)

Quick backend for the frontend in this repo. Uses the Hugging Face Inference API to:

- Transcribe audio with a Whisper model
- Produce AI analysis and numeric scores for supplied text

Setup

1. Copy `.env.example` to `.env` and fill in `HF_API_KEY`, `HF_WHISPER_MODEL`, and `HF_ANALYSIS_MODEL`.
2. Install dependencies:

```bash
npm install
```

3. Run server:

```bash
npm start
```

Endpoints

- `POST /transcribe` — multipart/form-data with field `audio` (file). Returns JSON with `transcription`.
- `POST /analyze` — JSON body `{ "text": "...", "context": "optional" }`. Returns `parsed` JSON if model returned JSON, plus raw output.

Examples

Transcribe (curl):

```bash
curl -X POST -H "Authorization: Bearer <token>" -F "audio=@myfile.wav" http://localhost:3000/transcribe
```

Analyze (curl):

```bash
curl -X POST http://localhost:3000/analyze \
  -H "Content-Type: application/json" \
  -d '{"text":"Your trend or output text here"}'
```

Notes

- Choose reliable models you have access to from Hugging Face. Some large/chat models may require extra authentication or spaces.
- This implementation attempts to parse JSON from model output; model prompts should be tuned to return strict JSON for best results.
- If `HF_API_KEY` is not set:
  - `POST /transcribe` returns demo transcription text with `continueFlow: true`.
  - `POST /analyze` returns local heuristic (non-AI) scores, and if no `text` is provided it uses demo text automatically.
