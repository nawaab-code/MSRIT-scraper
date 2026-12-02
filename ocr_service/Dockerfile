FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends libglib2.0-0 libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements-ocr.txt ./
RUN python -m pip install --only-binary=:all: -r requirements-ocr.txt

COPY ocr_service/__init__.py ocr_service/app.py ocr_service/recognition.py ./ocr_service/

USER 10001:10001
EXPOSE 8765
CMD ["python", "-m", "uvicorn", "ocr_service.app:app", "--host", "0.0.0.0", "--port", "8765", "--workers", "1", "--no-access-log", "--no-proxy-headers", "--ws", "none", "--limit-concurrency", "32", "--timeout-keep-alive", "3"]
