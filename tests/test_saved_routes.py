import json

import pytest
from fastapi.testclient import TestClient

from app.db import Database
from tests.test_api_routes import make_app, make_itinerary


@pytest.fixture
def db(tmp_path):
    return Database(tmp_path / "tracker.db")


@pytest.fixture
def client(db):
    return TestClient(make_app(db))


def _add(client, name: str) -> int:
    response = client.post(
        "/api/saved-routes", json={"name": name, "itinerary": make_itinerary().model_dump()}
    )
    assert response.status_code == 200
    return response.json()["id"]


def _names(client) -> list[str]:
    return [route["name"] for route in client.get("/api/saved-routes").json()]


def _insert_raw(db, itinerary_json: str) -> int:
    cur = db.conn.execute(
        "INSERT INTO saved_routes (name, position, itinerary_json, created_at) VALUES ('옛날', 0, ?, 1)",
        (itinerary_json,),
    )
    db.conn.commit()
    return cur.lastrowid


def test_added_route_is_listed_unchanged_and_last(client):
    first = _add(client, "출근")
    second = _add(client, "  퇴근 ")

    assert client.get("/api/saved-routes").json() == [
        {"id": first, "name": "출근", "itinerary": make_itinerary().model_dump()},
        {"id": second, "name": "퇴근", "itinerary": make_itinerary().model_dump()},
    ]


def test_duplicate_names_are_allowed(client):
    _add(client, "출근")
    _add(client, "출근")
    assert _names(client) == ["출근", "출근"]


def test_rename(client):
    route_id = _add(client, "출근")

    response = client.patch(f"/api/saved-routes/{route_id}", json={"name": " 회사 "})

    assert (response.status_code, response.json()["name"]) == (200, "회사")
    assert _names(client) == ["회사"]


def test_reorder_and_later_additions_go_last(client):
    a, b, c = (_add(client, name) for name in "abc")

    response = client.put("/api/saved-routes/order", json={"ids": [c, a, b]})

    assert response.status_code == 200
    assert [route["id"] for route in response.json()] == [c, a, b]
    _add(client, "d")
    assert _names(client) == ["c", "a", "b", "d"]


@pytest.mark.parametrize("pick", [
    lambda a, b: [b], lambda a, b: [b, a, 999], lambda a, b: [b, a, a], lambda a, b: [],
])
def test_reorder_with_a_different_set_changes_nothing(client, pick):
    a, b = _add(client, "a"), _add(client, "b")

    assert client.put("/api/saved-routes/order", json={"ids": pick(a, b)}).status_code == 409
    assert _names(client) == ["a", "b"]


def test_delete(client):
    a, _ = _add(client, "a"), _add(client, "b")

    response = client.delete(f"/api/saved-routes/{a}")

    assert (response.status_code, response.json()) == (200, {"ok": True})
    assert _names(client) == ["b"]


def test_unknown_id_is_404(client):
    assert client.patch("/api/saved-routes/9", json={"name": "a"}).status_code == 404
    assert client.delete("/api/saved-routes/9").status_code == 404


@pytest.mark.parametrize(("name", "status"), [("   ", 422), ("가" * 21, 422), ("가" * 20, 200)])
def test_name_length(client, name, status):
    route_id = _add(client, "a")
    body = {"name": name, "itinerary": make_itinerary().model_dump()}
    assert client.post("/api/saved-routes", json=body).status_code == status
    assert client.patch(f"/api/saved-routes/{route_id}", json={"name": name}).status_code == status


def test_routes_survive_reopening_the_database(tmp_path):
    path = tmp_path / "tracker.db"
    _add(TestClient(make_app(Database(path))), "출근")
    assert _names(TestClient(make_app(Database(path)))) == ["출근"]


def test_old_saved_route_still_loads(client, db):
    itinerary = make_itinerary().model_dump()
    del itinerary["is_reversed"]
    for leg in itinerary["legs"]:
        for field in ("mode", "shape", "transfer_walk_shape", "transfer_walk_time"):
            del leg[field]
    _insert_raw(db, json.dumps(itinerary))

    (route,) = client.get("/api/saved-routes").json()

    assert route["itinerary"]["legs"][0]["mode"] == "SUBWAY"
    assert route["itinerary"]["legs"][0]["shape"] == []


def test_unreadable_row_is_skipped_not_deleted(client, db):
    broken = _insert_raw(db, "{}")
    a, b = _add(client, "a"), _add(client, "b")

    assert _names(client) == ["a", "b"]
    # the owner can't see the broken row, so it must not block reordering
    assert client.put("/api/saved-routes/order", json={"ids": [b, a]}).status_code == 200
    assert _names(client) == ["b", "a"]
    assert client.patch(f"/api/saved-routes/{broken}", json={"name": "x"}).status_code == 404
    assert db.conn.execute("SELECT COUNT(*) FROM saved_routes").fetchone()[0] == 3
