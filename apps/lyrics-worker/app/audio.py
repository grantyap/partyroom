from pathlib import Path
from typing import Any


def load_mono_audio(audio_path: Path) -> tuple[Any, int]:
    import numpy as np
    import soundfile as sf
    import soxr

    audio, sample_rate = sf.read(audio_path, dtype="float32", always_2d=True)
    mono = np.mean(audio, axis=1, dtype=np.float32)
    del audio
    target_sample_rate = 16_000
    if sample_rate != target_sample_rate:
        mono = soxr.resample(
            mono, sample_rate, target_sample_rate, quality="HQ"
        ).astype(np.float32, copy=False)
    return mono, target_sample_rate
