# Own_Server: RMS backend image (FastAPI API and the background worker share it).
# Build from the repository root:  docker build -f deploy/own-server/api.Dockerfile .
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    TZ=Asia/Kolkata

# tzdata: the app works in Asia/Kolkata (cron jobs, document dates).
RUN apt-get update \
 && apt-get install -y --no-install-recommends tzdata \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependencies first (cached until the lock file changes), pinned by uv.lock.
COPY backend/pyproject.toml backend/uv.lock ./
RUN pip install uv \
 && uv export --frozen --no-dev --no-emit-project -o requirements.txt \
 && pip install -r requirements.txt \
 && pip uninstall -y uv \
 && rm requirements.txt

COPY backend/app ./app
# First Super Admin of a fresh install (rms.ps1 install).
COPY backend/scripts/bootstrap_super_admin.py ./scripts/bootstrap_super_admin.py

RUN useradd --system --uid 10001 --home-dir /app rms && chown -R rms /app
USER rms

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4)"

# The worker service overrides the command with: python -m app.worker
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", \
     "--proxy-headers", "--forwarded-allow-ips", "*", "--no-server-header"]
