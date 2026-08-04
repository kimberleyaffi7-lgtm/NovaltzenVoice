# Use official Node.js 20 Alpine lightweight image
FROM node:20-alpine

# Set working directory inside container
WORKDIR /app

# Copy package files and install production dependencies
COPY package*.json ./
RUN npm ci --only=production

# Copy application source code and public assets
COPY . .

# Expose default application port
EXPOSE 3000

# Set environment to production
ENV NODE_ENV=production
ENV PORT=3000

# Health check instructions for orchestrators
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1

# Start the Voice AI backend server
CMD ["node", "server.js"]
