"""Todo deadlines are calendar days, encoded by the UTC date of a timestamp."""

from datetime import date, datetime, time, timezone
from typing import Annotated

from pydantic import AfterValidator


def utc_due_time(value: datetime) -> datetime:
    # Date-only input and SQLite timestamps carry no offset.
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


TodoDueDate = Annotated[datetime, AfterValidator(utc_due_time)]


def start_of_due_day(day: date) -> datetime:
    return datetime.combine(day, time.min, tzinfo=timezone.utc)
