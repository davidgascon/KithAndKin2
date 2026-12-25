FROM python:3.13-alpine
WORKDIR /app
COPY server.py .
COPY static ./static
RUN adduser -D -u 10001 kith && mkdir /data && chown kith:kith /data
ENV DATA_DIR=/data PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
USER kith
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD wget -qO /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["python", "server.py"]
