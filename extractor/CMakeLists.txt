# Settlers II asset extractor (s2extract), built on libsiedler2 from Return to the Roots.
#
#   emcmake cmake -S extractor -B build -DRTTR_LIBS_DIR=<folder with libsiedler2, libutil, libendian> \
#       -DCMAKE_PREFIX_PATH=<Boost for WebAssembly> ...
#
# build.sh fetches the libraries, compiles Boost for WebAssembly and runs this.
# Without Emscripten, it builds a native command line tool (for testing): s2extract <file> <outDir> [palette]
cmake_minimum_required(VERSION 3.16...3.31)
project(s2extract CXX C)

set(RTTR_LIBS_DIR "" CACHE PATH "Folder containing the libsiedler2, libutil and libendian sources")
foreach(lib libsiedler2 libutil libendian)
    if(NOT EXISTS "${RTTR_LIBS_DIR}/${lib}/CMakeLists.txt")
        message(FATAL_ERROR "${lib} not found: set RTTR_LIBS_DIR to the folder containing libsiedler2, libutil and libendian")
    endif()
endforeach()

set(CMAKE_CXX_STANDARD 17)
set(BUILD_TESTING OFF CACHE BOOL "" FORCE)
set(RTTR_BUILD_LIBSIEDLER2_EXAMPLES OFF CACHE BOOL "" FORCE)
list(APPEND CMAKE_MODULE_PATH "${RTTR_LIBS_DIR}/libutil/cmake")

if(EMSCRIPTEN)
    # Native WebAssembly exceptions, for all the code and Boost
    add_compile_options(-fwasm-exceptions -sUSE_ZLIB=1 -sUSE_BZIP2=1)
    add_link_options(-fwasm-exceptions -sUSE_ZLIB=1 -sUSE_BZIP2=1)
endif()

include(RttrBoostCfg)
find_package(Boost 1.74 REQUIRED COMPONENTS filesystem iostreams nowide)

add_subdirectory("${RTTR_LIBS_DIR}/libendian" libendian EXCLUDE_FROM_ALL)

# Only the common part of libutil (its network part is not needed). conditional_src comes from libutil/libs.
function(conditional_src listVar cond nameTrue nameFalse)
    if(${cond})
        set(srcToRemove ${nameFalse})
    else()
        set(srcToRemove ${nameTrue})
    endif()
    list(REMOVE_ITEM ${listVar} ${CMAKE_CURRENT_SOURCE_DIR}/${srcToRemove})
    set(${listVar} ${${listVar}} PARENT_SCOPE)
endfunction()
add_subdirectory("${RTTR_LIBS_DIR}/libutil/libs/common" s25util_common EXCLUDE_FROM_ALL)
if(EMSCRIPTEN)
    # getExecutablePath() has no implementation for the browser: replace it by a stub
    get_target_property(_utilSources s25util_common SOURCES)
    list(FILTER _utilSources EXCLUDE REGEX "getExecutablePath\\.cpp$")
    list(APPEND _utilSources "${CMAKE_CURRENT_SOURCE_DIR}/emscripten_stubs.cpp")
    set_property(TARGET s25util_common PROPERTY SOURCES ${_utilSources})
endif()

add_subdirectory("${RTTR_LIBS_DIR}/libsiedler2" libsiedler2 EXCLUDE_FROM_ALL)

add_executable(s2extract s2extract.cpp)
target_link_libraries(s2extract PRIVATE siedler2)

set(_pal "${RTTR_LIBS_DIR}/libsiedler2/examples/pal5.act")
if(EMSCRIPTEN)
    target_link_libraries(s2extract PRIVATE z)
    target_link_options(s2extract PRIVATE
        -O2
        -sMODULARIZE=1
        -sEXPORT_NAME=createS2Extract
        -sENVIRONMENT=web,worker
        -sALLOW_MEMORY_GROWTH=1
        -sINITIAL_MEMORY=64MB
        -sINVOKE_RUN=0
        -sEXIT_RUNTIME=0
        -sEXPORTED_FUNCTIONS=_s2x_extract,_s2x_overrides,_s2x_log,_s2x_version
        -sEXPORTED_RUNTIME_METHODS=FS,ccall,UTF8ToString
        "--embed-file=${_pal}@/pal5.act"
    )
    set_target_properties(s2extract PROPERTIES SUFFIX ".js")
    set_property(TARGET s2extract APPEND PROPERTY LINK_DEPENDS "${_pal}")
else()
    find_package(ZLIB REQUIRED)
    target_link_libraries(s2extract PRIVATE ZLIB::ZLIB)
    target_compile_definitions(s2extract PRIVATE S2X_DEFAULT_PALETTE="${_pal}")
endif()
