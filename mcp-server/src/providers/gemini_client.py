import sys
import os
import json
import asyncio
import io
from dotenv import load_dotenv
from google import genai
from google.genai import types

# Load environment variables from .env file
load_dotenv(os.path.join(os.path.dirname(__file__), '../../.env'))


async def run_chat(input_data: dict):
    # Request format: {"model": "...", "messages": [...], "stream": bool, "temperature": ...}
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise ValueError("GEMINI_API_KEY not found in environment")

        model_id = input_data.get("model")
        messages = input_data.get("messages", [])
        stream = input_data.get("stream", False)
        temperature = input_data.get("temperature", 0.7)
        response_format = input_data.get("response_format")
        google_search = input_data.get("google_search", False)

        client = genai.Client(api_key=api_key)

        # Build GenerateContentConfig
        config_kwargs = {"temperature": temperature}

        # Add Google Search Tool if requested
        if google_search:
            config_kwargs["tools"] = [types.Tool(google_search=types.GoogleSearch())]

        if response_format and isinstance(response_format, dict):
            rf_type = response_format.get("type")
            if rf_type == "json_object":
                config_kwargs["response_mime_type"] = "application/json"
            elif rf_type == "json_schema" and "json_schema" in response_format:
                schema_def = response_format["json_schema"].get("schema")
                if schema_def:
                    config_kwargs["response_mime_type"] = "application/json"
                    config_kwargs["response_json_schema"] = schema_def

        config = types.GenerateContentConfig(**config_kwargs)

        # Convert simple messages to SDK format supporting text and image_url parts
        import base64
        sdk_messages = []
        for m in messages:
            content = m["content"]
            parts = []
            if isinstance(content, list):
                for item in content:
                    if item.get("type") == "text":
                        parts.append(types.Part(text=item.get("text")))
                    elif item.get("type") == "image_url":
                        img_url = item.get("image_url", {}).get("url", "")
                        if img_url.startswith("data:"):
                            try:
                                header, data_str = img_url.split(";base64,")
                                mime_type = header.replace("data:", "")
                                img_bytes = base64.b64decode(data_str)
                                parts.append(types.Part.from_bytes(data=img_bytes, mime_type=mime_type))
                            except Exception as parse_err:
                                raise ValueError(f"Failed to parse base64 image: {str(parse_err)}")
                        else:
                            raise ValueError("Gemini Python client expects base64 data URLs for image inputs")
            else:
                parts.append(types.Part(text=content))

            # Google GenAI SDK requires role to be 'user' or 'model' (not 'assistant' or 'system')
            raw_role = m.get("role", "user")
            sdk_role = "model" if raw_role == "assistant" else ("user" if raw_role == "system" else raw_role)

            sdk_messages.append(types.Content(
                role=sdk_role,
                parts=parts
            ))

        if stream:
            async for chunk in await client.aio.models.generate_content_stream(
                model=model_id,
                contents=sdk_messages,
                config=config
            ):
                # Output chunk text immediately for streaming
                if chunk.text:
                    print(json.dumps({"type": "chunk", "text": chunk.text}), flush=True)
            print(json.dumps({"type": "done"}), flush=True)
        else:
            response = await client.aio.models.generate_content(
                model=model_id,
                contents=sdk_messages,
                config=config
            )

            # Prepare standard response
            result = {
                "type": "response",
                "text": response.text,
                "usage": {
                    "prompt_tokens": response.usage_metadata.prompt_token_count,
                    "completion_tokens": response.usage_metadata.candidates_token_count,
                    "total_tokens": response.usage_metadata.total_token_count
                }
            }
            print(json.dumps(result), flush=True)


# ── audio collector (mic or WAV file) ─────────────────────────────────────────
def _collect_audio(listen_seconds: int, audio_file: str | None) -> bytes | None:
    if listen_seconds == 0:
        return None
    if audio_file:
        import soundfile as sf
        import numpy as np
        data, sr = sf.read(audio_file, dtype="int16", always_2d=False)
        if sr != 16000:
            factor = 16000 / sr
            new_len = int(len(data) * factor)
            data = np.interp(
                np.linspace(0, len(data) - 1, new_len),
                np.arange(len(data)),
                data.astype(np.float64),
            ).astype(np.int16)
        return data.tobytes()
    import sounddevice as sd
    import numpy as np
    frames = sd.rec(
        int(listen_seconds * 16000),
        samplerate=16000, channels=1, dtype="int16", blocking=True,
    )
    return frames.flatten().tobytes()


# ── live voice branch ─────────────────────────────────────────────────────────
async def run_live_voice(input_data: dict) -> None:
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise ValueError("GEMINI_API_KEY not found in environment")

    model_id      = input_data.get("model", "gemini-live-2.5-flash-preview")
    question      = input_data.get("question", "")
    system_instr  = input_data.get("system_instruction", "")
    listen_secs   = int(input_data.get("listen_seconds", 25))
    voice         = input_data.get("voice", "en-default")
    resume_handle = input_data.get("resume_handle")
    audio_file    = input_data.get("audio_file")

    # v1beta required for enable_affective_dialog; gemini.ts baseURL already v1beta
    client = genai.Client(
        api_key=api_key,
        http_options={"api_version": "v1beta"},
    )

    config_kwargs: dict = {
        "speech_config": types.SpeechConfig(
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice)
            ),
            language_code="en-US",
        ),
        "input_audio_transcription": {},
        "output_audio_transcription": {},
        "response_modalities": ["AUDIO", "TEXT"],
    }
    if system_instr:
        config_kwargs["system_instruction"] = types.Content(
            role="user", parts=[types.Part(text=system_instr)]
        )
    if resume_handle:
        config_kwargs["session_resumption"] = types.SessionResumptionConfig(
            handle=resume_handle
        )

    config = types.LiveConnectConfig(**config_kwargs)

    user_transcript  = ""
    model_transcript = ""
    new_handle       = None
    interrupted      = False

    async with client.aio.live.connect(model=model_id, config=config) as session:
        if question:
            await session.send_client_content(
                turns=types.Content(role="user", parts=[types.Part(text=question)]),
                turn_complete=True,
            )
        pcm_bytes = _collect_audio(listen_secs, audio_file)
        if pcm_bytes:
            await session.send_realtime_input(
                audio=types.Blob(data=pcm_bytes, mime_type="audio/pcm;rate=16000")
            )
        async for msg in session.receive():
            if msg.session_resumption_update and msg.session_resumption_update.resumable:
                new_handle = msg.session_resumption_update.new_handle
            if msg.server_content:
                sc = msg.server_content
                if sc.input_transcription and sc.input_transcription.text:
                    user_transcript += sc.input_transcription.text
                if sc.output_transcription and sc.output_transcription.text:
                    model_transcript += sc.output_transcription.text
                if sc.interrupted:
                    interrupted = True
                if sc.turn_complete:
                    break

    print(json.dumps({
        "type": "voice_result",
        "question": question,
        "user_transcript": user_transcript.strip(),
        "model_transcript": model_transcript.strip(),
        "interrupted": interrupted,
        "resume_handle": new_handle,
    }), flush=True)


# ── updated main dispatcher ───────────────────────────────────────────────────
async def main():
    try:
        input_data = json.loads(sys.stdin.read())
        mode = input_data.get("mode", "chat")
        if mode == "live_voice":
            await run_live_voice(input_data)
        else:
            await run_chat(input_data)
    except Exception as e:
        print(json.dumps({"type": "error", "message": str(e)}), file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
