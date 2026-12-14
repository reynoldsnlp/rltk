# CI image for the Playwright tests: Node, Chromium for the locked Playwright
# version, the tools the tests shell out to, and the language models.
# Built and pushed by .github/workflows/ci-image.yml; the build context is scripts/.
FROM node:22-bookworm-slim
# Links the ghcr.io package to the repository, so its workflows can pull it.
LABEL org.opencontainers.image.source=https://github.com/reynoldsnlp/rltk

ARG PLAYWRIGHT_VERSION
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

RUN test -n "$PLAYWRIGHT_VERSION" \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git lsof python3 unzip zip \
 && npx -y "playwright@${PLAYWRIGHT_VERSION}" install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm

# Models land in /opt/rltk/docs/rltk/resources/models; the test job copies them
# into the checkout.
COPY preflight-offscreen-resources.sh /opt/rltk/scripts/
RUN /opt/rltk/scripts/preflight-offscreen-resources.sh --online
