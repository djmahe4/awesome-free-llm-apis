"""Offline regression tests for gemini_client.py (no network or API key needed)."""
import asyncio
import json
import os
import sys
from unittest.mock import AsyncMock, MagicMock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import gemini_client  # noqa: E402


def test_run_chat_prints_a_response(monkeypatch, capsys):
    response = MagicMock(text="hi")
    response.usage_metadata = MagicMock(
        prompt_token_count=1, candidates_token_count=2, total_token_count=3
    )
    client = MagicMock()
    client.aio.models.generate_content = AsyncMock(return_value=response)
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setattr(gemini_client.genai, "Client", lambda **_: client)

    asyncio.run(gemini_client.run_chat({"model": "m", "messages": [{"role": "user", "content": "x"}]}))

    assert json.loads(capsys.readouterr().out)["text"] == "hi"


def test_collect_audio_downmixes_stereo(tmp_path):
    sf = pytest.importorskip("soundfile")
    np = pytest.importorskip("numpy")
    wav = tmp_path / "stereo.wav"
    sf.write(wav, np.zeros((8000, 2), dtype="int16"), 8000)

    # 1 s at 8 kHz stereo becomes 16000 mono 16-bit samples
    assert len(gemini_client._collect_audio(1, str(wav))) == 32000
