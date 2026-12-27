FROM mcr.microsoft.com/playwright:v1.65.2-noble
COPY --chmod=755 fleet /usr/local/bin/fleet
ENV CHROME=/ms-playwright/chromium-1255/chrome-linux64/chrome
USER pwuser
ENTRYPOINT ["/usr/local/bin/fleet"]
