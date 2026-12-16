import pytest

from app import journey as journey_mod


@pytest.fixture(autouse=True)
def no_live_subway_feed(monkeypatch):
    """Keep platform polling off the network in every test.

    Each real feed request is a live Seoul Open API call. Only the name
    `app.journey` imported is replaced, so the respx tests of
    `subway_feed.fetch_line_snapshot` still exercise the real parser. A test
    that needs particular snapshots patches `journey_mod.fetch_line_snapshot`
    again; the later patch wins. Yields the base URLs that were "fetched".
    """
    calls: list[str] = []

    async def fake_fetch_line_snapshot(base_url, line_id):
        calls.append(base_url)
        return []

    monkeypatch.setattr(journey_mod, "fetch_line_snapshot", fake_fetch_line_snapshot)
    yield calls


@pytest.fixture(autouse=True)
def no_live_aeroapi(monkeypatch):
    """Every AeroAPI call is billed: fail any test that reaches it unpatched.

    Tests that exercise flight logging patch `app.aeroapi.lookup_flights` /
    `fetch_track` again; the later patch wins. tests/test_aeroapi.py imports the
    real functions by name before this runs and mocks HTTP with respx.
    """
    from app import aeroapi

    async def refuse(*args, **kwargs):
        raise AssertionError("live AeroAPI call in test")

    monkeypatch.setattr(aeroapi, "lookup_flights", refuse)
    monkeypatch.setattr(aeroapi, "fetch_track", refuse)
