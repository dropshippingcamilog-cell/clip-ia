"""The voice alone, without the music, with Demucs (htdemucs, MIT).

Usage: python -I scripts/separate-vocals.py <in.f32> <out.f32>
  <in.f32>   stereo 44.1 kHz float32 little-endian samples, interleaved (the app decodes them with its own FFmpeg)
  <out.f32>  the vocals stem in the same format

The model (~80 MB) is downloaded on first use to the Torch hub cache. Runs in the venv made by
scripts/install-audio-tools.mjs.
"""

import os
import sys

try:
    # Downloads trust the certificates Windows trusts (a company proxy, antivirus HTTPS scanning), not only certifi's.
    import truststore

    truststore.inject_into_ssl()
except ImportError:
    pass

import numpy as np
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model


def main() -> None:
    in_path, out_path = sys.argv[1], sys.argv[2]
    torch.set_num_threads(max(1, min(4, (os.cpu_count() or 2) // 2)))
    samples = np.fromfile(in_path, dtype="<f4").reshape(-1, 2).T.copy()
    mix = torch.from_numpy(samples)
    model = get_model("htdemucs")
    model.eval()
    # Normalised as Demucs' own command line does.
    reference = mix.mean(0)
    mean, std = reference.mean(), reference.std() + 1e-8
    with torch.no_grad():
        sources = apply_model(model, ((mix - mean) / std)[None], device="cpu", split=True, overlap=0.25, progress=False)[0]
    vocals = sources[model.sources.index("vocals")] * std + mean
    vocals.T.contiguous().numpy().astype("<f4").tofile(out_path)


if __name__ == "__main__":
    main()
