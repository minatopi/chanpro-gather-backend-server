"""Convert TiDB CSV exports into D1 inserts. Source CSV files must have headers."""

import argparse
import csv
import json
from datetime import datetime, timezone
from pathlib import Path


TABLES = {
    "ai_conversations": ("id", "user_id", "title", "created_at", "updated_at"),
    "ai_messages": (
        "id", "conversation_id", "user_id", "role", "message_type",
        "content", "image_url", "image_urls", "created_at",
    ),
    "ai_user_settings": ("user_id", "system_prompt", "updated_at"),
}


def sql_value(column, value):
    if column in {"id", "conversation_id"}:
        number = int(value)
        if not 1 <= number <= 2**53 - 1:
            raise ValueError(f"{column} is outside the supported ID range")
        return str(number)
    if column in {"created_at", "updated_at"}:
        date = datetime.fromisoformat(value)
        if date.tzinfo is None:
            date = date.replace(tzinfo=timezone.utc)
        value = date.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    if column in {"image_url", "image_urls"} and value in {"", "NULL", "\\N"}:
        return "NULL"
    if column == "image_urls":
        value = json.dumps(json.loads(value), ensure_ascii=False)
    if "\0" in value:
        return "CAST(X'" + value.encode("utf-8").hex() + "' AS TEXT)"
    return "'" + value.replace("'", "''") + "'"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exports", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    csv.field_size_limit(16 * 1024 * 1024)
    with args.output.open("x", encoding="utf-8", newline="\n") as output:
        for table, columns in TABLES.items():
            with (args.exports / (table + ".csv")).open(encoding="utf-8-sig", newline="") as source:
                reader = csv.DictReader(source)
                if not set(columns).issubset(reader.fieldnames or ()):
                    raise ValueError(f"Missing columns in {table}.csv: expected {', '.join(columns)}")
                for row in reader:
                    values = ", ".join(sql_value(column, row[column]) for column in columns)
                    output.write(f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({values});\n")


if __name__ == "__main__":
    main()
