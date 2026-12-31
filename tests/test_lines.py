import pytest

from app.lines import BUSAN_LINES, LINE_KEY_TO_API_ID, tmap_route_to_line_key


def test_line_key_to_api_id_covers_every_currently_supported_line():
    assert LINE_KEY_TO_API_ID == {
        "1호선": "1", "2호선": "2", "3호선": "3", "4호선": "4", "5호선": "5",
        "6호선": "6", "7호선": "7", "8호선": "8", "9호선": "9",
        "GTX-A": "151",
        "중앙선": "101",
        "경의중앙선": "101",
        "수인분당선": "102",
        "신분당선": "103",
        "경춘선": "104",
        "경강선": "105",
        "우이신설선": "106",
        "서해선": "107",
        "공항철도": "108",
        "부산1호선": "busan/1", "부산2호선": "busan/2", "부산3호선": "busan/3", "부산4호선": "busan/4",
        "동해선": "busan/101", "부산김해경전철": "busan/102",
    }


def test_tmap_route_to_line_key_unchanged_for_covered_and_aliased_routes():
    assert tmap_route_to_line_key("수도권3호선") == "3호선"
    assert tmap_route_to_line_key("수도권9호선(급행)") == "9호선"
    assert tmap_route_to_line_key("수도권분당선") == "수인분당선"
    assert tmap_route_to_line_key("수도권신림선") is None


@pytest.mark.parametrize("route", ["부산1호선", "부산2호선", "부산3호선", "부산4호선", "동해선", "부산김해경전철"])
def test_busan_routes_keep_tmaps_name(route):
    assert tmap_route_to_line_key(route) == route
    assert route in BUSAN_LINES


def test_busan_and_seoul_line_1_are_different_lines():
    assert tmap_route_to_line_key("수도권1호선") == "1호선"
    assert LINE_KEY_TO_API_ID["1호선"] != LINE_KEY_TO_API_ID["부산1호선"]
    assert "1호선" not in BUSAN_LINES
