FROM node:22-alpine

WORKDIR /app

# Install production dependencies deterministically
COPY package.json package-lock.json* ./
RUN npm install --omit=dev && npm cache clean --force

# Copy application source and static assets
COPY src ./src
COPY public ./public
COPY sample_data ./sample_data

ENV NODE_ENV=production
ENV PORT=8080

# Run as built-in non-root user for Cloud Run container hardening
USER node

EXPOSE 8080

CMD ["node", "src/server.js"]
