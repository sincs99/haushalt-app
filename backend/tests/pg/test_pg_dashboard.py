"""Concurrent first reads and calendar dates with a non-UTC PostgreSQL session."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import event

from app import database
from app.models import ChoreAssignment
from app.services.chore_scheduler import today_in_tz
from tests.pg.harness import run_parallel, status_codes


def test_parallel_dashboard_reads_preserve_chore_rotation(client, db, household):
    today = today_in_tz("Europe/Zurich")
    created = client.post(household.url("/chores/"), headers=household.headers(), json={
        "title": "Bad", "recurrence": "weekly", "weekday": today.weekday(),
        "rotation_order": [str(user_id) for user_id in household.user_ids],
    })
    assert created.status_code == 201
    responses = run_parallel(lambda _: client.get(household.url("/dashboard"), headers=household.headers()), 3)
    assert status_codes(responses) == [200, 200, 200]
    for response in responses:
        assert [item["due_date"] for item in response.json()["chores"]["items"]] == [today.isoformat()]
    assignments = db.query(ChoreAssignment).filter_by(household_id=household.id).order_by(ChoreAssignment.due_date)
    assert [(a.due_date, a.assigned_user_id) for a in assignments] == [
        (today, household.user_ids[0]), (today + timedelta(days=7), household.user_ids[1]),
    ]


def test_todo_keeps_household_due_day_with_non_utc_database(client, make_household):
    zone = "America/New_York"
    household = make_household(["Anna"], timezone_name=zone)
    today = today_in_tz(zone)

    def local_session_timezone(connection):
        connection.exec_driver_sql("SET LOCAL TIME ZONE 'America/New_York'")

    event.listen(database.engine, "begin", local_session_timezone)
    try:
        created = client.post(household.url("/todos/"), headers=household.headers(), json={
            "title": "Einkaufen", "due_date": today.isoformat(),
        })
        assert created.status_code == 201
        listed = client.get(household.url("/todos/"), headers=household.headers()).json()[0]
        assert datetime.fromisoformat(listed["due_date"]) == datetime.combine(today, datetime.min.time(), timezone.utc)
        section = client.get(household.url("/dashboard"), headers=household.headers()).json()["todos"]
        assert section["overdue_count"] == 0
        assert section["items"][0]["is_overdue"] is False
        assert client.get(household.url("/dashboard/badge"), headers=household.headers()).json()["count"] == 1
    finally:
        event.remove(database.engine, "begin", local_session_timezone)
