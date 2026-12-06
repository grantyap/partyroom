import tempfile
import tomllib
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf

from app.audio import load_mono_audio


class AudioTest(unittest.TestCase):
    def test_load_mono_audio_resamples_stereo_to_16khz_mono(self) -> None:
        sample_rate = 44_100
        duration_seconds = 0.25
        samples = int(sample_rate * duration_seconds)
        t = np.linspace(0, duration_seconds, samples, endpoint=False, dtype=np.float32)
        stereo = np.stack([np.sin(2 * np.pi * 440 * t), np.sin(2 * np.pi * 440 * t)], axis=1)

        with tempfile.TemporaryDirectory() as tmp:
            wav_path = Path(tmp) / "tone.wav"
            sf.write(wav_path, stereo, sample_rate)
            mono, target_rate = load_mono_audio(wav_path)

        self.assertEqual(target_rate, 16_000)
        self.assertEqual(mono.ndim, 1)
        self.assertEqual(mono.dtype, np.float32)
        self.assertAlmostEqual(len(mono), int(16_000 * duration_seconds), delta=8)

    def test_audio_dependencies_are_declared_for_all_platforms(self) -> None:
        pyproject_path = Path(__file__).resolve().parents[1] / "pyproject.toml"
        data = tomllib.loads(pyproject_path.read_text(encoding="utf-8"))
        dependencies: list[str] = data["project"]["dependencies"]

        for package in ("soundfile", "soxr"):
            matches = [
                dep
                for dep in dependencies
                if dep.split(";", 1)[0].strip().lower().startswith(f"{package}==")
            ]
            self.assertTrue(
                matches,
                f"{package} must be declared directly in [project].dependencies",
            )
            self.assertTrue(
                all(";" not in dep for dep in matches),
                f"{package} must not be restricted to a single platform: {matches}",
            )


if __name__ == "__main__":
    unittest.main()
