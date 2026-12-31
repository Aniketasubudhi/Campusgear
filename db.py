# db.py - the ONE place that knows how to connect to the database
import os
import psycopg2
import psycopg2.extras
from dotenv import load_dotenv

load_dotenv()   # reads the .env file in this folder


def get_connection():
    return psycopg2.connect(
        host=os.getenv("DB_HOST", "localhost"),
        port=os.getenv("DB_PORT", "5432"),
        dbname=os.getenv("DB_NAME", "campusgear"),
        user=os.getenv("DB_USER", "postgres"),
        password=os.getenv("DB_PASSWORD", ""),
    )


def query(sql, params=None):
    """Run a SELECT and return a list of dictionaries (one per row)."""
    conn = get_connection()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql, params)
            return cur.fetchall()
    finally:
        conn.close()


def run(sql, params=None):
    """Run a statement that CHANGES data (SELECT fn_...(), INSERT, UPDATE).
    Everything happens in one transaction: it is saved only if it all worked."""
    conn = get_connection()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql, params)
            rows = cur.fetchall() if cur.description else []
        conn.commit()
        return rows
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
