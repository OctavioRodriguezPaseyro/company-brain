# Self-hosted Company Brain API.
# Runs TypeScript directly with tsx so the same scripts used in development
# also run in the container.
FROM node:22-alpine
# poppler-utils provides pdftotext for the sandboxed PDF text-layer parser.
RUN apk add --no-cache poppler-utils
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY migrations ./migrations
EXPOSE 3000
ENTRYPOINT ["sh", "scripts/entrypoint.sh"]
