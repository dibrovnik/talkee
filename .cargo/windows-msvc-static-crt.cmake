# Toolchain file forcing the static MSVC CRT for every CMake target built by
# the Rust dependencies (ct2rs / CTranslate2 and llama-cpp-sys-2 / llama.cpp).
# The Visual Studio generator ignores `-MT` passed through CMAKE_C_FLAGS, so
# the runtime must be selected through CMAKE_MSVC_RUNTIME_LIBRARY. Rust itself
# is built with `-C target-feature=+crt-static` (see .cargo/config.toml),
# which requires matching native libraries.
#
# Note: `MSVC` is not defined yet while a toolchain file is processed (it is
# set by project()), so the host check is used instead.
if(CMAKE_HOST_WIN32)
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>" CACHE STRING "" FORCE)
  # Some dependencies pin an older cmake_minimum_required(), which resets
  # policy CMP0091 to OLD; re-apply the runtime selection right after
  # project() as well.
  set(CMAKE_PROJECT_INCLUDE "${CMAKE_CURRENT_LIST_DIR}/windows-msvc-static-crt-after.cmake")
endif()
