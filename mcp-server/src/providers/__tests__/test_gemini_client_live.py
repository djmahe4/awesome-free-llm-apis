import subprocess, json, sys, os, pytest

SCRIPT = os.path.join(os.path.dirname(__file__), "..", "gemini_client.py")


@pytest.mark.skipif(not os.getenv("GEMINI_API_KEY"), reason="needs GEMINI_API_KEY")
def test_live_voice_text_only_turn():
    """listen_seconds=0 -> text-only turn, no mic needed. Must return voice_result or error."""
    payload = json.dumps({
        "mode": "live_voice",
        "model": "gemini-live-2.5-flash-preview",
        "question": "Say hello in one sentence.",
        "listen_seconds": 0,
        "voice": "en-default",
    })
    r = subprocess.run(
        [sys.executable, SCRIPT],
        input=payload, capture_output=True, text=True, timeout=60
    )
    last_line = r.stdout.strip().splitlines()[-1]
    out = json.loads(last_line)
    assert out["type"] in ("voice_result", "error"), f"unexpected: {out}"
