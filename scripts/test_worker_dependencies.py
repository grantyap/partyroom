"""Verify every Python worker's imports are satisfied across all target platforms.

Prevents Linux-only transitive dependencies (such as qwen-asr -> librosa -> soxr)
from masking missing dependencies on Apple Silicon macOS (--group mac) or other
platform/accelerator environments.
"""

from __future__ import annotations

import ast
import re
import subprocess
import sys
import tomllib
import unittest
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]

LINUX_X86_64_ENV = {
    "sys_platform": "linux",
    "platform_machine": "x86_64",
    "os_name": "posix",
    "implementation_name": "cpython",
    "python_version": "3.12",
    "python_full_version": "3.12.14",
}

MACOS_ARM64_ENV = {
    "sys_platform": "darwin",
    "platform_machine": "arm64",
    "os_name": "posix",
    "implementation_name": "cpython",
    "python_version": "3.12",
    "python_full_version": "3.12.14",
}

IMPORT_TO_DISTRIBUTIONS: dict[str, tuple[str, ...]] = {
    "audio_separator": ("audio-separator",),
    "mlx_audio_separator": ("mlx-audio-separator",),
    "mlx_qwen3_asr": ("mlx-qwen3-asr",),
    "onnx": ("onnx", "onnx-weekly"),
    "onnx2torch": ("onnx2torch", "onnx2torch-py313"),
    "onnxruntime": ("onnxruntime", "onnxruntime-gpu"),
    "partyroom_activity_worker": ("partyroom-activity-worker",),
    "qwen_asr": ("qwen-asr",),
    "swift_f0": ("swift-f0",),
}

# Imports that are only loaded by a specific backend/accelerator entrypoint and
# intentionally omitted from other platform environments.
EXCLUDED_IMPORTS: dict[tuple[str, str], frozenset[str]] = {
    ("apps/lyrics-worker", "macos-arm64"): frozenset({"qwen_asr", "torch"}),
    ("apps/lyrics-worker", "linux-cpu"): frozenset({"mlx_qwen3_asr"}),
    ("apps/lyrics-worker", "linux-cu128"): frozenset({"mlx_qwen3_asr"}),
    ("apps/lyrics-worker", "linux-rocm64"): frozenset({"mlx_qwen3_asr"}),
    ("apps/stem-worker", "macos-arm64"): frozenset({"onnxruntime", "torch"}),
    ("apps/stem-worker", "linux-nvidia"): frozenset({"mlx", "mlx_audio_separator"}),
    ("apps/stem-worker", "linux-amd"): frozenset({"mlx", "mlx_audio_separator"}),
}

# Packages invoked via CLI (e.g. `python -m uvicorn`) or required at startup
# even if not directly imported by `app/*.py`.
REQUIRED_RUNTIME_DISTRIBUTIONS: dict[str, tuple[str, ...]] = {
    "apps/lyrics-worker": ("uvicorn",),
    "apps/stem-worker": ("uvicorn", "audioread"),
    "apps/annotations-worker": ("uvicorn",),
}

# Backend-specific imports that must be present in the environments that run them.
EXPECTED_BACKEND_IMPORTS: dict[tuple[str, str], tuple[str, ...]] = {
    ("apps/lyrics-worker", "macos-arm64"): ("mlx_qwen3_asr", "soxr", "soundfile"),
    ("apps/lyrics-worker", "linux-cpu"): ("qwen_asr", "torch", "soxr", "soundfile"),
    ("apps/lyrics-worker", "linux-cu128"): ("qwen_asr", "torch", "soxr", "soundfile"),
    ("apps/lyrics-worker", "linux-rocm64"): ("qwen_asr", "torch", "soxr", "soundfile"),
    ("apps/stem-worker", "macos-arm64"): ("mlx", "mlx_audio_separator", "audio_separator"),
    ("apps/stem-worker", "linux-nvidia"): ("audio_separator", "onnxruntime", "torch"),
    ("apps/stem-worker", "linux-amd"): ("audio_separator", "onnx", "onnx2torch", "torch"),
}


@dataclass(frozen=True)
class WorkerProfile:
    worker: str
    name: str
    uv_export_args: tuple[str, ...]
    env: dict[str, str]


WORKER_PROFILES: tuple[WorkerProfile, ...] = (
    WorkerProfile("apps/lyrics-worker", "macos-arm64", ("--group", "mac"), MACOS_ARM64_ENV),
    WorkerProfile("apps/lyrics-worker", "linux-cpu", ("--extra", "cpu"), LINUX_X86_64_ENV),
    WorkerProfile("apps/lyrics-worker", "linux-cu128", ("--extra", "cu128"), LINUX_X86_64_ENV),
    WorkerProfile("apps/lyrics-worker", "linux-rocm64", ("--extra", "rocm64"), LINUX_X86_64_ENV),
    WorkerProfile("apps/stem-worker", "macos-arm64", ("--group", "mac"), MACOS_ARM64_ENV),
    WorkerProfile("apps/stem-worker", "linux-nvidia", ("--extra", "nvidia"), LINUX_X86_64_ENV),
    WorkerProfile("apps/stem-worker", "linux-amd", ("--extra", "amd"), LINUX_X86_64_ENV),
    WorkerProfile("apps/annotations-worker", "linux-cpu", (), LINUX_X86_64_ENV),
)


def normalize_dist_name(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def import_to_distributions(module_name: str) -> tuple[str, ...]:
    mapped = IMPORT_TO_DISTRIBUTIONS.get(module_name, (module_name,))
    return tuple(normalize_dist_name(name) for name in mapped)


def _version_tuple(value: str) -> tuple[int, ...]:
    parts = [int(part) for part in re.findall(r"\d+", value)]
    return tuple(parts)


def evaluate_marker(marker: str, env: dict[str, str]) -> bool:
    """Evaluate a PEP 508 environment marker against a target environment dict."""
    tree = ast.parse(marker, mode="eval")
    version_keys = {"python_version", "python_full_version"}

    def eval_node(node: ast.AST) -> object:
        if isinstance(node, ast.Expression):
            return eval_node(node.body)
        if isinstance(node, ast.BoolOp):
            if isinstance(node.op, ast.And):
                return all(bool(eval_node(v)) for v in node.values)
            if isinstance(node.op, ast.Or):
                return any(bool(eval_node(v)) for v in node.values)
            raise ValueError(f"Unsupported boolean operator in marker: {marker!r}")
        if isinstance(node, ast.Compare):
            if len(node.ops) != 1 or len(node.comparators) != 1:
                raise ValueError(f"Unsupported chained comparison in marker: {marker!r}")
            left_node = node.left
            right_node = node.comparators[0]
            left = eval_node(left_node)
            right = eval_node(right_node)
            op = node.ops[0]
            is_version = (
                isinstance(left_node, ast.Name) and left_node.id in version_keys
            ) or (
                isinstance(right_node, ast.Name) and right_node.id in version_keys
            )
            if is_version and isinstance(left, str) and isinstance(right, str):
                left_cmp: object = _version_tuple(left)
                right_cmp: object = _version_tuple(right)
            else:
                left_cmp = left
                right_cmp = right
            if isinstance(op, ast.Eq):
                return left_cmp == right_cmp
            if isinstance(op, ast.NotEq):
                return left_cmp != right_cmp
            if isinstance(op, ast.Lt):
                return left_cmp < right_cmp  # type: ignore[operator]
            if isinstance(op, ast.LtE):
                return left_cmp <= right_cmp  # type: ignore[operator]
            if isinstance(op, ast.Gt):
                return left_cmp > right_cmp  # type: ignore[operator]
            if isinstance(op, ast.GtE):
                return left_cmp >= right_cmp  # type: ignore[operator]
            if isinstance(op, ast.In):
                return str(left) in str(right)
            if isinstance(op, ast.NotIn):
                return str(left) not in str(right)
            raise ValueError(f"Unsupported comparison operator in marker: {marker!r}")
        if isinstance(node, ast.Name):
            if node.id not in env:
                raise ValueError(f"Unknown marker variable {node.id!r} in marker: {marker!r}")
            return env[node.id]
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return node.value
        raise ValueError(f"Unsupported AST node {type(node).__name__} in marker: {marker!r}")

    return bool(eval_node(tree))


def parse_exported_distributions(
    export_output: str,
    worker_dir: Path,
    env: dict[str, str],
) -> set[str]:
    """Return normalized distribution names active for `env` from `uv export` output."""
    distributions: set[str] = set()
    for raw_line in export_output.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or line.startswith("-"):
            continue
        if ";" in line:
            spec, marker = line.split(";", 1)
            if not evaluate_marker(marker.strip(), env):
                continue
        else:
            spec = line
        spec = spec.strip()
        if not spec:
            continue
        if spec.startswith((".", "/", "file://")):
            local_path = (
                Path(spec.removeprefix("file://"))
                if spec.startswith("file://")
                else (worker_dir / spec).resolve()
            )
            pyproject = local_path / "pyproject.toml"
            if pyproject.exists():
                data = tomllib.loads(pyproject.read_text(encoding="utf-8"))
                distributions.add(normalize_dist_name(data["project"]["name"]))
            continue
        match = re.match(r"^([A-Za-z0-9][A-Za-z0-9._-]*)", spec)
        if not match:
            raise ValueError(f"Could not parse requirement line: {raw_line!r}")
        distributions.add(normalize_dist_name(match.group(1)))
    return distributions


def collect_third_party_imports(app_dir: Path) -> dict[str, set[str]]:
    """Map third-party top-level module names to the files under `app_dir` that import them."""
    local_modules = {app_dir.name}
    for path in app_dir.glob("*.py"):
        local_modules.add(path.stem)

    imports: dict[str, set[str]] = {}
    for py_file in sorted(app_dir.rglob("*.py")):
        rel = py_file.relative_to(app_dir.parent).as_posix()
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            module_name: str | None = None
            if isinstance(node, ast.Import):
                for alias in node.names:
                    top = alias.name.split(".", 1)[0]
                    if top not in sys.stdlib_module_names and top not in local_modules:
                        imports.setdefault(top, set()).add(rel)
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                module_name = node.module.split(".", 1)[0]
                if (
                    module_name not in sys.stdlib_module_names
                    and module_name not in local_modules
                ):
                    imports.setdefault(module_name, set()).add(rel)
    return imports


def export_worker_lock(profile: WorkerProfile) -> set[str]:
    worker_dir = REPO_ROOT / profile.worker
    result = subprocess.run(
        [
            "uv",
            "export",
            "--locked",
            "--no-dev",
            "--no-hashes",
            "--no-header",
            "--no-annotate",
            *profile.uv_export_args,
        ],
        cwd=worker_dir,
        check=True,
        capture_output=True,
        text=True,
    )
    return parse_exported_distributions(result.stdout, worker_dir, profile.env)


def find_missing_imports(
    imports: dict[str, set[str]],
    distributions: set[str],
    excluded: frozenset[str] = frozenset(),
) -> list[str]:
    missing: list[str] = []
    for module_name, files in sorted(imports.items()):
        if module_name in excluded:
            continue
        candidates = import_to_distributions(module_name)
        if not any(dist in distributions for dist in candidates):
            file_list = ", ".join(sorted(files))
            expected = " or ".join(f"'{dist}'" for dist in candidates)
            missing.append(f"{module_name} (expected dist {expected}, imported by {file_list})")
    return missing


class WorkerDependencyParityTest(unittest.TestCase):
    def test_marker_evaluator_catches_linux_only_transitive_soxr_on_macos(self) -> None:
        simulated_export = "\n".join(
            [
                "../../packages/activity-worker-python",
                "fastapi==0.116.1",
                "soundfile==0.14.0",
                "soxr==1.1.0 ; sys_platform != 'darwin'",
                "mlx-qwen3-asr==0.3.5 ; platform_machine == 'arm64' and sys_platform == 'darwin'",
            ]
        )
        worker_dir = REPO_ROOT / "apps/lyrics-worker"
        mac_dists = parse_exported_distributions(simulated_export, worker_dir, MACOS_ARM64_ENV)
        linux_dists = parse_exported_distributions(simulated_export, worker_dir, LINUX_X86_64_ENV)

        imports = {"soundfile": {"app/audio.py"}, "soxr": {"app/audio.py"}}
        self.assertEqual(find_missing_imports(imports, linux_dists), [])
        missing_on_mac = find_missing_imports(imports, mac_dists)
        self.assertEqual(
            missing_on_mac,
            ["soxr (expected dist 'soxr', imported by app/audio.py)"],
        )

    def test_all_worker_imports_are_locked_for_every_supported_platform(self) -> None:
        for profile in WORKER_PROFILES:
            with self.subTest(worker=profile.worker, profile=profile.name):
                app_dir = REPO_ROOT / profile.worker / "app"
                imports = collect_third_party_imports(app_dir)
                distributions = export_worker_lock(profile)
                excluded = EXCLUDED_IMPORTS.get((profile.worker, profile.name), frozenset())

                missing = find_missing_imports(imports, distributions, excluded=excluded)
                self.assertEqual(
                    missing,
                    [],
                    f"{profile.worker} ({profile.name}) has imports not satisfied by uv.lock: {missing}",
                )

                for required_dist in REQUIRED_RUNTIME_DISTRIBUTIONS.get(profile.worker, ()):
                    self.assertIn(
                        normalize_dist_name(required_dist),
                        distributions,
                        f"{profile.worker} ({profile.name}) is missing runtime package {required_dist!r}",
                    )

                for expected_import in EXPECTED_BACKEND_IMPORTS.get(
                    (profile.worker, profile.name), ()
                ):
                    candidates = import_to_distributions(expected_import)
                    self.assertTrue(
                        any(dist in distributions for dist in candidates),
                        f"{profile.worker} ({profile.name}) is missing expected backend package {candidates!r}",
                    )

    def test_shared_amd_rocm_dockerfile_matches_worker_lockfiles(self) -> None:
        dockerfile = (REPO_ROOT / "docker/ml-worker.amd.Dockerfile").read_text(
            encoding="utf-8"
        )
        for worker, extra in (
            ("apps/stem-worker", "amd"),
            ("apps/lyrics-worker", "rocm64"),
        ):
            pyproject = tomllib.loads(
                (REPO_ROOT / worker / "pyproject.toml").read_text(encoding="utf-8")
            )
            deps = pyproject["project"]["optional-dependencies"][extra]
            torch_ver = next(
                re.search(r"torch==([0-9.]+)", dep).group(1)  # type: ignore[union-attr]
                for dep in deps
                if dep.startswith("torch==")
            )
            triton_ver = next(
                re.search(r"pytorch-triton-rocm==([0-9.]+)", dep).group(1)  # type: ignore[union-attr]
                for dep in deps
                if dep.startswith("pytorch-triton-rocm==")
            )
            self.assertIn(f"torch=={torch_ver}+rocm6.4", dockerfile)
            self.assertIn(f"pytorch-triton-rocm=={triton_ver}", dockerfile)


if __name__ == "__main__":
    unittest.main()
