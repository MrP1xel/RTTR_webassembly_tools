#!/usr/bin/env bash
# Build the Settlers II asset extractor for the web (WebAssembly).
#
#   ./build.sh [options]
#
# Steps: install Emscripten (if needed) -> fetch libsiedler2, libutil and libendian (Return to the Roots)
# -> cross-compile the needed Boost libraries -> compile the extractor -> assemble a ready-to-host folder (dist/).
# Run ./build.sh --help for the options. Details in README.md.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

WORK_DIR="${ROOT}/work"
OUT_DIR="${ROOT}/dist"
EMSDK_VERSION="7.0.1"
BOOST_VERSION="1.86.0"
CLEAN=0
JOBS="$(nproc 2>/dev/null || echo 2)"

# Versions of the Return to the Roots libraries (those used by s25client at the time of writing).
# Override with the environment variables, e.g. LIBSIEDLER2_REF=master ./build.sh
RTTR_GITHUB="https://github.com/Return-To-The-Roots"
LIBSIEDLER2_REF="${LIBSIEDLER2_REF:-62d848dfcfc9d6be715953377b838ac24f995106}"
LIBUTIL_REF="${LIBUTIL_REF:-cfde181c3ec73782cfc8f7c510e721913fb81fae}"
LIBENDIAN_REF="${LIBENDIAN_REF:-e8a66d90961487cc30d1885d8ead345e14bbd733}"

usage() {
    cat <<EOF
Usage: $0 [options]

  --work DIR            Working folder for sources, dependencies and build (default: ./work)
  --out DIR             Output folder to put on a web server (default: ./dist)
  --emsdk VERSION       Emscripten version installed when emcc is not available (default: ${EMSDK_VERSION})
  --clean               Delete the build folder first (keeps Boost and emsdk)
  -h, --help            Show this help

Library versions (environment variables): LIBSIEDLER2_REF, LIBUTIL_REF, LIBENDIAN_REF (branch, tag or commit)
EOF
}

while [ $# -gt 0 ]; do
    case "$1" in
        --work) WORK_DIR="$(realpath -m "$2")"; shift 2 ;;
        --out) OUT_DIR="$(realpath -m "$2")"; shift 2 ;;
        --emsdk) EMSDK_VERSION="$2"; shift 2 ;;
        --clean) CLEAN=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "Unknown option: $1"; usage; exit 1 ;;
    esac
done

LIBS_DIR="${WORK_DIR}/libs"
DEPS_DIR="${WORK_DIR}/deps"
PREFIX="${DEPS_DIR}/prefix"
BUILD_DIR="${WORK_DIR}/build"

step() { printf '\n\033[1;33m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------------------------------------------------------
step "Checking required tools"
missing=()
for tool in git cmake ninja python3 curl tar xz; do
    command -v "$tool" >/dev/null || missing+=("$tool")
done
[ ${#missing[@]} -eq 0 ] || die "Missing tools: ${missing[*]}
On Debian/Ubuntu: sudo apt install git cmake ninja-build python3 curl xz-utils"
mkdir -p "${WORK_DIR}"

# ---------------------------------------------------------------------------------------------------------------
step "Emscripten"
if ! command -v emcc >/dev/null; then
    EMSDK_DIR="${WORK_DIR}/emsdk"
    [ -d "${EMSDK_DIR}" ] || git clone --depth 1 https://github.com/emscripten-core/emsdk.git "${EMSDK_DIR}"
    "${EMSDK_DIR}/emsdk" install "${EMSDK_VERSION}"
    "${EMSDK_DIR}/emsdk" activate "${EMSDK_VERSION}"
    # shellcheck disable=SC1091
    source "${EMSDK_DIR}/emsdk_env.sh" >/dev/null
fi
echo "Using $(emcc --version | head -n1)"

# ---------------------------------------------------------------------------------------------------------------
step "Getting libsiedler2, libutil and libendian"
fetch_lib() { # name ref
    local name=$1 ref=$2 dir="${LIBS_DIR}/$1"
    if [ ! -d "${dir}/.git" ]; then
        git init -q "${dir}"
        git -C "${dir}" remote add origin "${RTTR_GITHUB}/${name}.git"
    fi
    git -C "${dir}" fetch -q --depth 1 origin "${ref}"
    git -C "${dir}" checkout -q --force --detach FETCH_HEAD
    git -C "${dir}" clean -qfdx
    echo "${name} at $(git -C "${dir}" log -1 --format='%h (%ad) %s' --date=short)"
}
fetch_lib libsiedler2 "${LIBSIEDLER2_REF}"
fetch_lib libutil "${LIBUTIL_REF}"
fetch_lib libendian "${LIBENDIAN_REF}"

# ---------------------------------------------------------------------------------------------------------------
step "Compiling Boost ${BOOST_VERSION} for WebAssembly (only the first time)"
embuilder build zlib bzip2
if [ ! -f "${PREFIX}/lib/libboost_nowide.a" ]; then
    mkdir -p "${DEPS_DIR}/src"
    boostSrc="${DEPS_DIR}/src/boost-${BOOST_VERSION}"
    if [ ! -d "${boostSrc}" ]; then
        curl -fL -o "${DEPS_DIR}/src/boost.tar.xz" \
            "https://github.com/boostorg/boost/releases/download/boost-${BOOST_VERSION}/boost-${BOOST_VERSION}-b2-nodocs.tar.xz"
        tar -xJf "${DEPS_DIR}/src/boost.tar.xz" -C "${DEPS_DIR}/src"
    fi
    (
        cd "${boostSrc}"
        [ -x b2 ] || ./bootstrap.sh
        echo "using emscripten : : emcc ;" > user-config.jam
        ./b2 --user-config=user-config.jam toolset=emscripten link=static runtime-link=static variant=release \
            threading=multi --with-filesystem --with-iostreams --with-nowide --with-system \
            -sNO_ZLIB=0 -sNO_BZIP2=0 -sNO_LZMA=1 -sNO_ZSTD=1 \
            cxxflags="-O2 -fwasm-exceptions -sUSE_BZIP2=1 -sUSE_ZLIB=1" cflags="-O2 -sUSE_BZIP2=1 -sUSE_ZLIB=1" \
            --prefix="${PREFIX}" -j"${JOBS}" install
    )
    # b2 records the libraries as 64 bit, but they are wasm32: drop that check from the CMake configs
    python3 - "${PREFIX}/lib/cmake" <<'EOF'
import glob, os, re, sys
for p in glob.glob(os.path.join(sys.argv[1], '*', 'lib*-variant-static.cmake')):
    s = open(p).read()
    s = re.sub(r'if\(CMAKE_SIZEOF_VOID_P EQUAL 4\)\n.*?\nendif\(\)\n', '', s, flags=re.S)
    open(p, 'w').write(s)
EOF
fi

# ---------------------------------------------------------------------------------------------------------------
step "Compiling the extractor"
if [ "${CLEAN}" -eq 1 ]; then rm -rf "${BUILD_DIR:?}"; fi
emcmake cmake -S "${ROOT}/extractor" -B "${BUILD_DIR}" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release \
    -DRTTR_LIBS_DIR="${LIBS_DIR}" \
    -DCMAKE_PREFIX_PATH="${PREFIX}" \
    -DCMAKE_FIND_ROOT_PATH="${PREFIX}" \
    -DBoost_DIR="${PREFIX}/lib/cmake/Boost-${BOOST_VERSION}" \
    -DBoost_USE_STATIC_LIBS=ON \
    -DBoost_USE_STATIC_RUNTIME=ON \
    -DRTTR_USE_STATIC_BOOST=ON
cmake --build "${BUILD_DIR}" --target s2extract -j"${JOBS}"

# ---------------------------------------------------------------------------------------------------------------
step "Assembling ${OUT_DIR}"
mkdir -p "${OUT_DIR}"
rm -f "${OUT_DIR}"/{index.html,worker.js,s2extract.js,s2extract.wasm,VERSION.txt}
cp "${ROOT}"/web/* "${BUILD_DIR}"/s2extract.{js,wasm} "${OUT_DIR}/"
cp "${ROOT}/mcp/server.mjs" "${OUT_DIR}/mcp-server.mjs"   # MCP server for AI assistants (serves this folder)
{
    echo "RTTR_webassembly_tools $(git -C "${ROOT}" rev-parse --short HEAD 2>/dev/null || echo '(no git)')"
    for lib in libsiedler2 libutil libendian; do
        echo "${lib} $(git -C "${LIBS_DIR}/${lib}" rev-parse HEAD)"
    done
} > "${OUT_DIR}/VERSION.txt"

cat <<EOF

Done: ${OUT_DIR}
Test it locally:   python3 -m http.server -d "${OUT_DIR}" 8080   then open http://localhost:8080/
EOF
