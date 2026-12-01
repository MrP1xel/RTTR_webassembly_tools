// Copyright (C) 2026 RTTR_webassembly contributors
//
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Replaces libutil's getExecutablePath.cpp, which has no implementation for the browser.

#include "s25util/getExecutablePath.h"

std::string getExecutablePath()
{
    return ""; // No executable file in a browser
}
