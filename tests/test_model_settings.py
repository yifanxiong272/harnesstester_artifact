"""Reference checks for shared helpers used by both Python workflows."""

import importlib
import json
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from common.model_settings import extra_request_body, message_content, parse_env_file


@pytest.fixture(params=["test_augmentF", "test_augment"])
def formal_client(request):
    root = os.environ.get("PROBE_FORMAL_ROOT")
    if not root:
        pytest.skip("set PROBE_FORMAL_ROOT for reference checks")
    import common

    directory = str(Path(root) / "src/common")
    if directory not in common.__path__:
        common.__path__.append(directory)
    return importlib.import_module(f"common.{request.param}.python.run.client")


def test_env_decoding_matches_both_clients(tmp_path, formal_client):
    source = tmp_path / "settings.env"
    assert parse_env_file(source) == formal_client.parse_env_file(source) == {}
    source.write_text(
        "# comment\nignored\nexport NAME = 'first'\nNAME=last=value\n"
        'QUOTED=" spaced "\nEMPTY=\n=blank-key\n'
    )
    assert parse_env_file(source) == formal_client.parse_env_file(source)


@pytest.mark.parametrize("content", ["", "plain", None, {"text": "value"}, ["part"]])
def test_message_decoding_matches_both_clients(formal_client, content):
    response = {"choices": [{"message": {"content": content}}]}
    assert message_content(response) == formal_client.message_content(response)
    assert message_content({}) == formal_client.message_content({}) == ""


def test_extra_request_body_reads_one_json_object(tmp_path):
    assert extra_request_body({}) == extra_request_body({"LLM_EXTRA_BODY": " "}) == {}
    source = tmp_path / "settings.env"
    source.write_text('LLM_EXTRA_BODY={"reasoning":{"enabled":false},"provider":{"sort":"latency"}}\n')
    assert extra_request_body(parse_env_file(source)) == {
        "reasoning": {"enabled": False},
        "provider": {"sort": "latency"},
    }


@pytest.mark.parametrize(
    ("raw", "message"),
    [
        ("{", "not valid JSON"),
        ("[1]", "must be a JSON object"),
        ('"text"', "must be a JSON object"),
        ('{"model": "other", "messages": []}', "cannot set messages, model"),
    ],
)
def test_extra_request_body_rejects_invalid_values(raw, message):
    with pytest.raises(SystemExit, match=message):
        extra_request_body({"LLM_EXTRA_BODY": raw})


def test_python_clients_send_extra_request_body(monkeypatch):
    from augment.python.run import client as augment_client
    from probe.python.run import client as probe_client

    sent = []

    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return b'{"choices": [{"message": {"content": "{}"}}]}'

    def urlopen(request, timeout):
        sent.append(json.loads(request.data))
        return Response()

    env = {"LLM_API_KEY": "fixture", "LLM_EXTRA_BODY": '{"reasoning": {"enabled": false}}'}
    for module in (augment_client, probe_client):
        monkeypatch.setattr(module.urllib.request, "urlopen", urlopen)
    augment_client.chat_completion(messages=[{"role": "user", "content": "q"}], model="m", env=env)
    probe_client.chat_completion(prompt="q", model="m", env=env)
    assert [body["reasoning"] for body in sent] == [{"enabled": False}] * 2
    assert all(body["response_format"] == {"type": "json_object"} for body in sent)


def test_augment_client_retries_non_json_body_then_reports_transport_failure(monkeypatch):
    from augment.python.run import client as augment_client

    bodies = [b"\n" * 18, b'{"choices": [{"message": {"content": "{}"}}]}']

    class Response:
        def __init__(self, body):
            self.body = body

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return self.body

    monkeypatch.setattr(augment_client.time, "sleep", lambda seconds: None)
    monkeypatch.setattr(
        augment_client.urllib.request, "urlopen", lambda request, timeout: Response(bodies.pop(0))
    )
    env = {"LLM_API_KEY": "fixture"}
    result = augment_client.chat_completion(messages=[{"role": "user", "content": "q"}], model="m", env=env)
    assert result["choices"][0]["message"]["content"] == "{}"

    monkeypatch.setattr(
        augment_client.urllib.request, "urlopen", lambda request, timeout: Response(b"\n" * 18)
    )
    # ConnectionError makes the workflow record model_failed and retry the target.
    with pytest.raises(ConnectionError, match="model request failed after 2 attempts"):
        augment_client.chat_completion(
            messages=[{"role": "user", "content": "q"}], model="m", env=env, retries=1
        )


def test_augment_session_rejects_invalid_extra_body_before_generation():
    from augment.python.run.runtime import ModelSession

    session = ModelSession(model="m", provider="openai", env={"LLM_API_KEY": "fixture", "LLM_EXTRA_BODY": "{"})
    with pytest.raises(SystemExit, match="LLM_EXTRA_BODY is not valid JSON"):
        session.validate()
