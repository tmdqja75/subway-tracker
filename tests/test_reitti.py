import json

import httpx
import pytest
import respx
from httpx import Response

from app.models import TrackPoint
from app.reitti import ReittiError, commit_workbench_patch, push_points


@respx.mock
async def test_push_points_reports_each_successful_transfer():
    route = respx.post("http://reitti.test/api/v1/ingest/owntracks").mock(
        side_effect=[Response(204), Response(200)]
    )
    progress = []

    async def record_progress(sent_points: int):
        progress.append(sent_points)

    sent = await push_points(
        "http://reitti.test",
        "token",
        [
            TrackPoint(lat=37.4980, lon=127.0277, ts=1, estimated=False),
            TrackPoint(lat=37.4766, lon=126.9816, ts=2, estimated=True),
        ],
        on_progress=record_progress,
    )

    assert sent == 2
    assert progress == [1, 2]
    assert [json.loads(call.request.content)["acc"] for call in route.calls] == [50, 100]


@respx.mock
async def test_commit_workbench_patch_sends_expected_patch():
    route = respx.post("http://reitti.test/api/v2/workbench/commit").mock(
        return_value=Response(200, json={"success": True, "message": "ok"})
    )

    await commit_workbench_patch("http://reitti.test", "token", "3", 1_000, 2_000)

    request = route.calls.last.request
    assert request.headers["X-API-Token"] == "token"
    assert request.headers["content-type"] == "application/json"
    body = request.content.decode()
    assert '"deviceId": "3"' in body or '"deviceId":"3"' in body


@respx.mock
async def test_commit_workbench_patch_raises_on_server_rejection():
    respx.post("http://reitti.test/api/v2/workbench/commit").mock(
        return_value=Response(200, json={"success": False, "message": "boom"})
    )

    with pytest.raises(ReittiError, match="boom"):
        await commit_workbench_patch("http://reitti.test", "token", "3", 1_000, 2_000)


@respx.mock
async def test_commit_workbench_patch_raises_on_connection_error():
    respx.post("http://reitti.test/api/v2/workbench/commit").mock(
        side_effect=httpx.ConnectError("boom")
    )

    with pytest.raises(ReittiError):
        await commit_workbench_patch("http://reitti.test", "token", "3", 1_000, 2_000)


@respx.mock
async def test_commit_workbench_patch_returns_job_id():
    respx.post("http://reitti.test/api/v2/workbench/commit").mock(
        return_value=Response(200, json={"success": True, "message": "ok", "jobId": "job-1"})
    )

    assert await commit_workbench_patch("http://reitti.test", "token", "3", 1_000, 2_000) == "job-1"


@respx.mock
async def test_push_points_overland_batches_geojson(monkeypatch):
    from app import reitti

    monkeypatch.setattr(reitti, "OVERLAND_BATCH", 2)
    route = respx.post("http://reitti.test/api/v1/ingest/overland").mock(
        return_value=Response(200, json={"result": "ok"})
    )
    points = [
        TrackPoint(lat=37.5, lon=126.4, ts=1_765_674_000, estimated=False),
        TrackPoint(lat=38.0, lon=170.0, ts=1_765_674_060, estimated=True),
        TrackPoint(lat=34.0, lon=-118.4, ts=1_765_674_120, estimated=False),
    ]

    assert await reitti.push_points_overland("http://reitti.test", "ft", points) == 3

    assert route.call_count == 2
    first = json.loads(route.calls[0].request.content)["locations"]
    assert route.calls[0].request.url.params["token"] == "ft"
    assert first[0] == {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [126.4, 37.5]},
        "properties": {"timestamp": "2025-12-14T01:00:00Z", "horizontal_accuracy": 50},
    }
    assert first[1]["properties"]["horizontal_accuracy"] == 100


@respx.mock
async def test_push_points_overland_auth_failure():
    from app.reitti import push_points_overland

    respx.post("http://reitti.test/api/v1/ingest/overland").mock(return_value=Response(401))

    with pytest.raises(ReittiError) as e:
        await push_points_overland("http://reitti.test", "bad", [TrackPoint(lat=1, lon=2, ts=3, estimated=False)])

    assert e.value.reason == "authentication"


@respx.mock
async def test_wait_for_workbench_job_polls_until_done():
    from app.reitti import wait_for_workbench_job

    route = respx.get("http://reitti.test/api/v2/workbench/jobs/j1").mock(
        side_effect=[
            Response(200, json={"done": False}),
            Response(200, json={"done": True, "success": True, "state": "COMPLETED"}),
        ]
    )

    await wait_for_workbench_job("http://reitti.test", "ft", "j1", interval=0)

    assert route.call_count == 2
    assert route.calls.last.request.headers["X-API-Token"] == "ft"


@respx.mock
async def test_wait_for_workbench_job_failure_and_timeout():
    from app.reitti import wait_for_workbench_job

    respx.get("http://reitti.test/api/v2/workbench/jobs/bad").mock(
        return_value=Response(200, json={"done": True, "success": False, "state": "FAILED"})
    )
    respx.get("http://reitti.test/api/v2/workbench/jobs/slow").mock(return_value=Response(200, json={"done": False}))

    with pytest.raises(ReittiError) as failed:
        await wait_for_workbench_job("http://reitti.test", "ft", "bad", interval=0)
    with pytest.raises(ReittiError) as slow:
        await wait_for_workbench_job("http://reitti.test", "ft", "slow", timeout=0, interval=0)

    assert failed.value.reason == "rejected"
    assert slow.value.reason == "timeout"
