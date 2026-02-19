require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const { transcribeWithHF, analyzeWithHF, analyzeHeuristically } = require('./hf.service');

const upload = multer();
const app = express();

app.use(cors());
app.use(express.json({ limit: '10mb' }));

const HF_API_KEY = process.env.HF_API_KEY;
const HF_WHISPER_MODEL = process.env.HF_WHISPER_MODEL || process.env.HF_STT_MODEL || 'openai/whisper-large-v3-turbo';
const HF_WHISPER_FALLBACK_MODEL = process.env.HF_STT_FALLBACK_MODEL || 'openai/whisper-large-v3';
const HF_EMOTION_MODEL = process.env.HF_EMOTION_MODEL || process.env.HF_ANALYSIS_MODEL || 'j-hartmann/emotion-english-distilroberta-base';
const HF_SENTIMENT_MODEL = process.env.HF_SENTIMENT_MODEL || 'cardiffnlp/twitter-roberta-base-sentiment-latest';
const HF_EMOTION_FALLBACK_MODEL = process.env.HF_EMOTION_FALLBACK_MODEL || '';
const HF_SENTIMENT_FALLBACK_MODEL = process.env.HF_SENTIMENT_FALLBACK_MODEL || 'distilbert/distilbert-base-uncased-finetuned-sst-2-english';
const PORT = process.env.PORT || 3000;
const DEMO_TRANSCRIPTION = 'Demo transcription: I am sharing a short sample speech for local testing without an API key.';

if (!HF_API_KEY) {
  console.warn('Warning: HF_API_KEY not set. /analyze will use local heuristic fallback, /transcribe will be unavailable.');
}

function makeSilentWavBuffer(durationMs = 1000, sampleRate = 16000) {
  const samples = Math.max(1, Math.floor((durationMs / 1000) * sampleRate));
  const dataBytes = samples * 2; // 16-bit mono PCM
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);
  // remaining bytes are already zeros (silence)
  return buffer;
}

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    models: {
      whisper: HF_WHISPER_MODEL,
      whisperFallback: HF_WHISPER_FALLBACK_MODEL,
      emotion: HF_EMOTION_MODEL,
      emotionFallback: HF_EMOTION_FALLBACK_MODEL || null,
      sentiment: HF_SENTIMENT_MODEL,
      sentimentFallback: HF_SENTIMENT_FALLBACK_MODEL
    }
  });
});

// Whisper debug probe: verifies HF key/model reachability with a generated silent WAV.
app.get('/debug/whisper', async (_req, res) => {
  if (!HF_API_KEY) {
    return res.status(500).json({ error: 'HF_API_KEY not configured on server' });
  }

  const wav = makeSilentWavBuffer(1000, 16000);
  const result = {
    ok: false,
    tested: {
      primary: HF_WHISPER_MODEL,
      fallback: HF_WHISPER_FALLBACK_MODEL
    },
    primary: null,
    fallback: null
  };

  try {
    const out = await transcribeWithHF({
      apiKey: HF_API_KEY,
      model: HF_WHISPER_MODEL,
      fileBuffer: wav,
      contentType: 'audio/wav'
    });
    result.primary = {
      ok: true,
      transcription: out.transcription || null
    };
    result.ok = true;
    return res.json(result);
  } catch (err) {
    result.primary = {
      ok: false,
      details: err.response
        ? { status: err.response.status, data: err.response.data }
        : { message: err.message }
    };
  }

  if (!HF_WHISPER_FALLBACK_MODEL || HF_WHISPER_FALLBACK_MODEL === HF_WHISPER_MODEL) {
    return res.status(502).json(result);
  }

  try {
    const out = await transcribeWithHF({
      apiKey: HF_API_KEY,
      model: HF_WHISPER_FALLBACK_MODEL,
      fileBuffer: wav,
      contentType: 'audio/wav'
    });
    result.fallback = {
      ok: true,
      transcription: out.transcription || null
    };
    result.ok = true;
    return res.json(result);
  } catch (err) {
    result.fallback = {
      ok: false,
      details: err.response
        ? { status: err.response.status, data: err.response.data }
        : { message: err.message }
    };
    return res.status(502).json(result);
  }
});

app.post('/transcribe', upload.single('audio'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No audio file uploaded (form field `audio`)' });
  }
  if (!HF_API_KEY) {
    return res.status(200).json({
      transcription: DEMO_TRANSCRIPTION,
      mode: 'heuristic_no_api_key',
      model: null,
      continueFlow: true,
      demo: true,
      message: 'Using demo transcription because HF_API_KEY is not configured.'
    });
  }

  try {
    let out = null;
    let usedModel = HF_WHISPER_MODEL;
    let primaryErr = null;

    try {
      out = await transcribeWithHF({
        apiKey: HF_API_KEY,
        model: HF_WHISPER_MODEL,
        fileBuffer: req.file.buffer,
        contentType: req.file.mimetype
      });
    } catch (err) {
      primaryErr = err;
      if (HF_WHISPER_FALLBACK_MODEL && HF_WHISPER_FALLBACK_MODEL !== HF_WHISPER_MODEL) {
        out = await transcribeWithHF({
          apiKey: HF_API_KEY,
          model: HF_WHISPER_FALLBACK_MODEL,
          fileBuffer: req.file.buffer,
          contentType: req.file.mimetype
        });
        usedModel = HF_WHISPER_FALLBACK_MODEL;
      } else {
        throw err;
      }
    }

    if (!out.transcription) {
      return res.status(502).json({
        error: 'HF transcription response did not include text',
        raw: out.raw,
        model: usedModel
      });
    }

    return res.json({
      raw: out.raw,
      transcription: out.transcription,
      model: usedModel,
      retried: !!primaryErr
    });
  } catch (err) {
    const details = err.response
      ? { status: err.response.status, data: err.response.data }
      : { message: err.message };

    return res.status(502).json({
      error: 'Transcription failed from Hugging Face',
      details,
      model: {
        primary: HF_WHISPER_MODEL,
        fallback: HF_WHISPER_FALLBACK_MODEL
      }
    });
  }
});

app.post('/analyze', async (req, res) => {
  if (!HF_API_KEY) {
    const { text } = req.body || {};
    const sourceText = text || DEMO_TRANSCRIPTION;
    const out = analyzeHeuristically(sourceText);
    out.demo = !text;
    if (!text) {
      out.message = 'Using demo analysis text because HF_API_KEY is not configured and no text was provided.';
    }
    return res.json(out);
  }

  const { text } = req.body || {};
  if (!text) {
    return res.status(400).json({ error: 'Request body must include `text`' });
  }

  try {
    const out = await analyzeWithHF({
      apiKey: HF_API_KEY,
      text,
      emotionModel: HF_EMOTION_MODEL,
      sentimentModel: HF_SENTIMENT_MODEL,
      emotionFallbackModel: HF_EMOTION_FALLBACK_MODEL,
      sentimentFallbackModel: HF_SENTIMENT_FALLBACK_MODEL
    });

    return res.json(out);
  } catch (err) {
    const details = err.response
      ? { status: err.response.status, data: err.response.data }
      : { message: err.message };

    return res.status(502).json({
      error: 'Analysis failed from Hugging Face',
      details,
      model: {
        emotion: HF_EMOTION_MODEL,
        sentiment: HF_SENTIMENT_MODEL,
        emotionFallback: HF_EMOTION_FALLBACK_MODEL || null,
        sentimentFallback: HF_SENTIMENT_FALLBACK_MODEL
      }
    });
  }
});

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
