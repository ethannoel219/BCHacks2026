FROM mcr.microsoft.com/devcontainers/python:1-3.12-bookworm

# System packages: GDAL CLI/headers, psql client, and basic tooling.
# (Wheels for geopandas/shapely/rasterio/pyproj bundle their own native libs,
# so these are for CLI work, `ogr2ogr`, and any source builds that sneak in.)
# The base image ships a Yarn apt source whose signing key is missing, which makes
# `apt-get update` fail. We use npm via the Node feature, so drop the Yarn source.
RUN grep -rl 'dl.yarnpkg.com' /etc/apt/sources.list.d/ 2>/dev/null | xargs -r rm -f \
    && apt-get update \
    && export DEBIAN_FRONTEND=noninteractive \
    && apt-get install -y --no-install-recommends \
        gdal-bin \
        libgdal-dev \
        postgresql-client \
        curl \
        git \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# uv for fast Python dependency management (installed system-wide, as root).
ENV UV_LINK_MODE=copy
RUN pip install --no-cache-dir uv

# The image's system Python is root-owned, so project dependencies go into a
# virtualenv that the non-root `vscode` user can write to.
ENV VIRTUAL_ENV=/opt/venv
RUN python -m venv "$VIRTUAL_ENV" \
    && chown -R vscode:vscode "$VIRTUAL_ENV"
ENV PATH="$VIRTUAL_ENV/bin:$PATH"

# Node.js 22 LTS is added by the Dev Container feature in devcontainer.json.
