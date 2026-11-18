"""Who speaks when, locally, with pyannote (speaker-diarization-community-1, CC-BY-4.0).

Usage: python -I scripts/diarize.py <audio.f32> <out.json>
  <audio.f32>  mono 16 kHz float32 little-endian samples (the app decodes them with its own FFmpeg)
  <out.json>   [{"start": s, "end": s, "speaker": "SPEAKER_00"}, ...], one turn per line of speech, no overlaps

The model is gated on Hugging Face: the first run downloads it with HF_TOKEN (a read token of an account that accepted
the model's terms); later runs use the local cache. Runs in the venv made by scripts/install-audio-tools.mjs.
"""

import json
import os
import sys

# pyannote 4 sends anonymous usage metrics unless told not to: turned off, so no usage data is sent.
os.environ["PYANNOTE_METRICS_ENABLED"] = "false"

try:
    # Downloads trust the certificates Windows trusts (a company proxy, antivirus HTTPS scanning), not only certifi's.
    import truststore

    truststore.inject_into_ssl()
except ImportError:
    pass

import numpy as np  # noqa: E402
import torch  # noqa: E402
from pyannote.audio import Pipeline  # noqa: E402

MODEL = "pyannote/speaker-diarization-community-1"
RATE = 16000


def main() -> None:
    audio_path, out_path = sys.argv[1], sys.argv[2]
    samples = np.fromfile(audio_path, dtype="<f4")
    waveform = torch.from_numpy(samples.copy()).unsqueeze(0)
    pipeline = Pipeline.from_pretrained(MODEL, token=os.environ.get("HF_TOKEN") or None)
    if pipeline is None:
        raise SystemExit("pyannote model unavailable (accept its terms on Hugging Face and set HF_TOKEN)")
    torch.set_num_threads(max(1, min(4, (os.cpu_count() or 2) // 2)))
    output = pipeline({"waveform": waveform, "sample_rate": RATE})
    # The exclusive version gives one speaker at a time, which is what words and framing need.
    annotation = getattr(output, "exclusive_speaker_diarization", None) or getattr(output, "speaker_diarization", output)
    turns = [
        {"start": round(turn.start, 3), "end": round(turn.end, 3), "speaker": str(speaker)}
        for turn, _, speaker in annotation.itertracks(yield_label=True)
    ]
    with open(out_path, "w", encoding="utf-8") as handle:
        json.dump(turns, handle)


if __name__ == "__main__":
    main()
