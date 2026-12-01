// Copyright (C) 2026 RTTR_webassembly contributors
//
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Settlers II asset extractor, compiled to WebAssembly.
//
// Reads the original game files with libsiedler2 (the file format library of Return to the Roots) and converts
// every item to a common format: PNG for images, WAV / MIDI for sounds, UTF-8 text, JSON for metadata.
//
// JavaScript API (see web/worker.js):
//   int s2x_extract(const char* inFile, const char* outDir, const char* paletteFile, int flags)
//       Extracts inFile into outDir (created). paletteFile: BBM/ACT/LBM palette used for paletted images
//       ("" = built-in PAL5). Returns the number of files written, or a negative value on failure.
//   int s2x_overrides(const char* inFile, const char* paletteFile, const char* jobsFile, const char* outDir)
//       Converts edited images back to the original item types and writes them as RTTR override files
//       (<index>.<type>.nx<X>.ny<Y>.bmp, the format of lstpacker) into outDir. jobsFile lists one image per line:
//       itemPath<TAB>width<TAB>height<TAB>nx<TAB>ny<TAB>rgbaFile (itemPath: "42", or "0/42" inside a BOB or font).
//       Returns the number of files written, or a negative value on failure.
//   const char* s2x_log()   Messages of the last call (warnings, errors)
//   const char* s2x_version()

#include "libsiedler2/Archiv.h"
#include "libsiedler2/ArchivItem_BitmapBase.h"
#include "libsiedler2/ArchivItem_Bitmap_Player.h"
#include "libsiedler2/ArchivItem_Bob.h"
#include "libsiedler2/ArchivItem_Font.h"
#include "libsiedler2/ArchivItem_Ini.h"
#include "libsiedler2/ArchivItem_Map.h"
#include "libsiedler2/ArchivItem_Map_Header.h"
#include "libsiedler2/ArchivItem_Palette.h"
#include "libsiedler2/ArchivItem_PaletteAnimation.h"
#include "libsiedler2/ArchivItem_Raw.h"
#include "libsiedler2/ArchivItem_Sound.h"
#include "libsiedler2/ArchivItem_Sound_Midi.h"
#include "libsiedler2/ArchivItem_Sound_Other.h"
#include "libsiedler2/ArchivItem_Sound_Wave.h"
#include "libsiedler2/ArchivItem_Sound_XMidi.h"
#include "libsiedler2/ArchivItem_Text.h"
#include "libsiedler2/ArchivItem_Bitmap.h"
#include "libsiedler2/ColorBGRA.h"
#include "libsiedler2/IAllocator.h"
#include "libsiedler2/ErrorCodes.h"
#include "libsiedler2/MIDI_Track.h"
#include "libsiedler2/libsiedler2.h"

#include <boost/filesystem.hpp>
#include <zlib.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <exception>
#include <fstream>
#include <map>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

#ifdef __EMSCRIPTEN__
#    include <emscripten/emscripten.h>
#else
#    define EMSCRIPTEN_KEEPALIVE
#endif

#ifndef S2X_DEFAULT_PALETTE
#    define S2X_DEFAULT_PALETTE "/pal5.act" // embedded into the WebAssembly module
#endif

namespace bfs = boost::filesystem;
using namespace libsiedler2;

namespace {

enum Flags
{
    FLAG_PLAYER_MASK = 1, // Also write a mask of the player color pixels for player bitmaps
    FLAG_RAW_SHADOWS = 2, // Keep the palette colors of shadow bitmaps instead of translucent black
};

std::ostringstream logStream;
std::string lastLog;
int numWritten = 0;
int extractFlags = 0;

// ---------------------------------------------------------------------------------------------------------------
// Output helpers

bool writeFile(const bfs::path& path, const void* data, size_t size)
{
    std::ofstream f(path.string(), std::ios::binary);
    if(!f || (size && !f.write(static_cast<const char*>(data), static_cast<std::streamsize>(size))))
    {
        logStream << "Cannot write " << path.string() << "\n";
        return false;
    }
    ++numWritten;
    return true;
}

bool writeFile(const bfs::path& path, const std::string& data)
{
    return writeFile(path, data.data(), data.size());
}

void putBE32(std::vector<uint8_t>& out, uint32_t v)
{
    out.push_back(static_cast<uint8_t>(v >> 24));
    out.push_back(static_cast<uint8_t>(v >> 16));
    out.push_back(static_cast<uint8_t>(v >> 8));
    out.push_back(static_cast<uint8_t>(v));
}

void putChunk(std::vector<uint8_t>& out, const char* type, const std::vector<uint8_t>& data)
{
    putBE32(out, static_cast<uint32_t>(data.size()));
    const size_t start = out.size();
    out.insert(out.end(), type, type + 4);
    out.insert(out.end(), data.begin(), data.end());
    putBE32(out, static_cast<uint32_t>(crc32(0, out.data() + start, static_cast<uInt>(out.size() - start))));
}

/// Encode 8 bit gray (channels=1) or RGBA (channels=4) pixels as PNG
bool writePNG(const bfs::path& path, unsigned width, unsigned height, unsigned channels, const uint8_t* pixels)
{
    if(width == 0 || height == 0)
        return false;
    std::vector<uint8_t> raw;
    raw.reserve((width * channels + 1) * height);
    for(unsigned y = 0; y < height; ++y)
    {
        raw.push_back(0); // filter: none
        const uint8_t* row = pixels + static_cast<size_t>(y) * width * channels;
        raw.insert(raw.end(), row, row + width * channels);
    }
    uLongf compSize = compressBound(static_cast<uLong>(raw.size()));
    std::vector<uint8_t> comp(compSize);
    if(compress2(comp.data(), &compSize, raw.data(), static_cast<uLong>(raw.size()), 6) != Z_OK)
        return false;
    comp.resize(compSize);

    std::vector<uint8_t> png = {0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'};
    std::vector<uint8_t> ihdr;
    putBE32(ihdr, width);
    putBE32(ihdr, height);
    ihdr.push_back(8);                        // bit depth
    ihdr.push_back(channels == 4 ? 6 : 0);    // color type: RGBA or gray
    ihdr.insert(ihdr.end(), {0, 0, 0});       // compression, filter, interlace
    putChunk(png, "IHDR", ihdr);
    putChunk(png, "IDAT", comp);
    putChunk(png, "IEND", {});
    return writeFile(path, png.data(), png.size());
}

std::string jsonEscape(const std::string& s)
{
    std::string r;
    for(const unsigned char c : s)
    {
        switch(c)
        {
            case '"': r += "\\\""; break;
            case '\\': r += "\\\\"; break;
            case '\n': r += "\\n"; break;
            case '\r': r += "\\r"; break;
            case '\t': r += "\\t"; break;
            default:
                if(c < 0x20)
                {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                    r += buf;
                } else
                    r += static_cast<char>(c);
        }
    }
    return r;
}

/// The game texts are Windows-1252 after the OEM conversion of libsiedler2: convert them to UTF-8
std::string cp1252ToUtf8(const std::string& s)
{
    static const uint16_t cp1252[32] = {0x20AC, 0x81,   0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021,
                                        0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8D,   0x017D, 0x8F,
                                        0x90,   0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014,
                                        0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x9D,   0x017E, 0x0178};
    std::string r;
    for(const unsigned char c : s)
    {
        unsigned cp = c;
        if(c >= 0x80 && c < 0xA0)
            cp = cp1252[c - 0x80];
        if(cp < 0x80)
            r += static_cast<char>(cp);
        else if(cp < 0x800)
        {
            r += static_cast<char>(0xC0 | (cp >> 6));
            r += static_cast<char>(0x80 | (cp & 0x3F));
        } else
        {
            r += static_cast<char>(0xE0 | (cp >> 12));
            r += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
            r += static_cast<char>(0x80 | (cp & 0x3F));
        }
    }
    return r;
}

/// Safe file name part from an item name
std::string sanitize(const std::string& name)
{
    std::string r;
    for(const unsigned char c : name)
    {
        if(std::isalnum(c) || c == '-' || c == '_' || c == '.')
            r += static_cast<char>(c);
        else if(c == ' ')
            r += '_';
    }
    while(!r.empty() && r.front() == '.')
        r.erase(r.begin());
    if(r.size() > 40)
        r.resize(40);
    return r;
}

const char* bobTypeName(BobType t)
{
    switch(t)
    {
        case BobType::None: return "none";
        case BobType::Sound: return "sound";
        case BobType::BitmapRLE: return "bitmap_rle";
        case BobType::Font: return "font";
        case BobType::BitmapPlayer: return "bitmap_player";
        case BobType::Palette: return "palette";
        case BobType::Bob: return "bob";
        case BobType::BitmapShadow: return "bitmap_shadow";
        case BobType::Map: return "map";
        case BobType::Text: return "text";
        case BobType::Raw: return "raw";
        case BobType::MapHeader: return "map_header";
        case BobType::Ini: return "ini";
        case BobType::Unset: return "unset";
        case BobType::Bitmap: return "bitmap";
        case BobType::PaletteAnim: return "palette_anim";
    }
    return "unknown";
}

// ---------------------------------------------------------------------------------------------------------------
// Converters

/// Metadata of one extracted item, written to info.json
struct Entry
{
    unsigned index;
    std::string type, name, file;
    std::string extra; // additional JSON members, starting with ','
};

class Extractor
{
public:
    explicit Extractor(const ArchivItem_Palette& palette) : palette_(palette) {}

    void extractArchive(const Archiv& archive, const bfs::path& dir, const std::string& prefix = "")
    {
        bfs::create_directories(dir);
        std::vector<Entry> entries;
        bool hasPalAnims = false;
        for(unsigned i = 0; i < archive.size(); ++i)
        {
            const ArchivItem* item = archive[i];
            if(!item)
                continue;
            if(item->getBobType() == BobType::PaletteAnim)
            {
                hasPalAnims = true;
                continue;
            }
            char idxBuf[16];
            std::snprintf(idxBuf, sizeof(idxBuf), "%04u", i);
            std::string stem = prefix + idxBuf;
            // libsiedler2 names unnamed items "untitled" and some loaders use the file path: ignore those
            const std::string rawName = item->getName();
            const bool meaningful = rawName != "untitled" && rawName.find_first_of("/\\") == std::string::npos;
            const std::string name = meaningful ? sanitize(rawName) : "";
            if(!name.empty())
                stem += "_" + name;
            Entry e{i, bobTypeName(item->getBobType()), meaningful ? rawName : "", "", ""};
            try
            {
                extractItem(*item, dir, stem, e);
            } catch(const std::exception& ex)
            {
                logStream << "Item " << i << ": " << ex.what() << "\n";
            }
            entries.push_back(e);
        }
        if(hasPalAnims)
        {
            std::ostringstream txt;
            for(unsigned i = 0; i < archive.size(); ++i)
            {
                if(const auto* anim = dynamic_cast<const ArchivItem_PaletteAnimation*>(archive[i]))
                    anim->writeToTxt(txt);
            }
            writeFile(dir / "paletteAnims.txt", txt.str());
            entries.push_back(Entry{static_cast<unsigned>(archive.size()), "palette_anim", "", "paletteAnims.txt", ""});
        }
        writeInfo(dir, entries);
    }

private:
    const ArchivItem_Palette& palette_;

    void writeInfo(const bfs::path& dir, const std::vector<Entry>& entries)
    {
        std::ostringstream js;
        js << "{\"items\":[";
        bool first = true;
        for(const Entry& e : entries)
        {
            js << (first ? "\n" : ",\n") << "{\"index\":" << e.index << ",\"type\":\"" << e.type << "\"";
            if(!e.name.empty())
                js << ",\"name\":\"" << jsonEscape(cp1252ToUtf8(e.name)) << "\"";
            if(!e.file.empty())
                js << ",\"file\":\"" << jsonEscape(e.file) << "\"";
            js << e.extra << "}";
            first = false;
        }
        js << "\n]}\n";
        writeFile(dir / "info.json", js.str());
    }

    void extractItem(const ArchivItem& item, const bfs::path& dir, const std::string& stem, Entry& e)
    {
        switch(item.getBobType())
        {
            case BobType::Bitmap:
            case BobType::BitmapRLE:
            case BobType::BitmapPlayer:
            case BobType::BitmapShadow:
                extractBitmap(dynamic_cast<const ArchivItem_BitmapBase&>(item), dir, stem, e);
                break;
            case BobType::Palette: extractPalette(dynamic_cast<const ArchivItem_Palette&>(item), dir, stem, e); break;
            case BobType::Sound: extractSound(dynamic_cast<const ArchivItem_Sound&>(item), dir, stem, e); break;
            case BobType::Text:
            {
                e.file = stem + ".txt";
                writeFile(dir / e.file, cp1252ToUtf8(dynamic_cast<const ArchivItem_Text&>(item).getText()));
                break;
            }
            case BobType::Ini:
            {
                e.file = stem + ".ini";
                std::ostringstream s;
                dynamic_cast<const ArchivItem_Ini&>(item).write(s);
                writeFile(dir / e.file, s.str());
                break;
            }
            case BobType::Raw:
            {
                const auto& data = dynamic_cast<const ArchivItem_Raw&>(item).getData();
                e.file = stem + ".bin";
                writeFile(dir / e.file, data.data(), data.size());
                e.extra = ",\"size\":" + std::to_string(data.size());
                break;
            }
            case BobType::Font:
            {
                const auto& font = dynamic_cast<const ArchivItem_Font&>(item);
                e.file = stem + ".font/";
                e.extra = ",\"dx\":" + std::to_string(font.getDx()) + ",\"dy\":" + std::to_string(font.getDy())
                          + ",\"unicode\":" + (font.isUnicode ? "true" : "false");
                extractArchive(font, dir / (stem + ".font"));
                break;
            }
            case BobType::Bob:
            {
                const auto& bob = dynamic_cast<const ArchivItem_Bob&>(item);
                e.file = stem + ".bob/";
                const bfs::path sub = dir / (stem + ".bob");
                extractArchive(bob, sub);
                std::ostringstream links;
                bob.writeLinks(links);
                writeFile(sub / "links.txt", links.str());
                break;
            }
            case BobType::Map: extractMap(dynamic_cast<const ArchivItem_Map&>(item), dir, stem, e); break;
            case BobType::MapHeader:
            {
                e.file = stem + ".json";
                writeFile(dir / e.file, mapHeaderJson(dynamic_cast<const ArchivItem_Map_Header&>(item)));
                break;
            }
            default: logStream << "Item " << e.index << ": type " << e.type << " not exported\n";
        }
    }

    void extractBitmap(const ArchivItem_BitmapBase& bmp, const bfs::path& dir, const std::string& stem, Entry& e)
    {
        const unsigned w = bmp.getWidth(), h = bmp.getHeight();
        e.extra = ",\"width\":" + std::to_string(w) + ",\"height\":" + std::to_string(h)
                  + ",\"nx\":" + std::to_string(bmp.getNx()) + ",\"ny\":" + std::to_string(bmp.getNy());
        if(w == 0 || h == 0)
            return;
        const ArchivItem_Palette* pal = bmp.getPalette() ? bmp.getPalette() : &palette_;
        std::vector<uint8_t> bgra(static_cast<size_t>(w) * h * 4, 0);

        const auto* player = dynamic_cast<const ArchivItem_Bitmap_Player*>(&bmp);
        if(player)
        {
            if(player->print(bgra.data(), w, h, TextureFormat::BGRA, pal) != 0)
                logStream << "Item " << e.index << ": cannot draw player bitmap\n";
        } else if(bmp.getFormat() == TextureFormat::Paletted && !bmp.getPalette())
        {
            const auto& px = bmp.getPixelData();
            for(size_t i = 0; i < static_cast<size_t>(w) * h; ++i)
            {
                if(!palette_.isTransparent(px[i]))
                    ColorBGRA(palette_.get(px[i])).toBGRA(&bgra[i * 4]);
            }
        } else
        {
            for(unsigned y = 0; y < h; ++y)
                for(unsigned x = 0; x < w; ++x)
                    bmp.getPixel(x, y).toBGRA(&bgra[(static_cast<size_t>(y) * w + x) * 4]);
        }

        const bool shadow = bmp.getBobType() == BobType::BitmapShadow && !(extractFlags & FLAG_RAW_SHADOWS);
        std::vector<uint8_t> rgba(bgra.size());
        for(size_t i = 0; i < bgra.size(); i += 4)
        {
            if(shadow)
            {
                rgba[i] = rgba[i + 1] = rgba[i + 2] = 0;
                rgba[i + 3] = bgra[i + 3] ? 0x80 : 0; // Shadows are drawn as translucent black in the game
            } else
            {
                rgba[i] = bgra[i + 2];
                rgba[i + 1] = bgra[i + 1];
                rgba[i + 2] = bgra[i];
                rgba[i + 3] = bgra[i + 3];
            }
        }
        e.file = stem + ".png";
        writePNG(dir / e.file, w, h, 4, rgba.data());
        // Hash of the pixels: lets the page find the images that were changed in an edited pack
        char crcBuf[16];
        std::snprintf(crcBuf, sizeof(crcBuf), "%08x",
                      static_cast<unsigned>(crc32(0, rgba.data(), static_cast<uInt>(rgba.size()))));
        e.extra += std::string(",\"crc\":\"") + crcBuf + "\"";
        // Images with their own palette (LBM screens, textures): give it to the editor
        if(bmp.getPalette() && *bmp.getPalette() != palette_)
        {
            std::vector<uint8_t> act(768);
            for(unsigned i = 0; i < 256; ++i)
            {
                const ColorRGB c = bmp.getPalette()->get(static_cast<uint8_t>(i));
                act[i * 3] = c.r;
                act[i * 3 + 1] = c.g;
                act[i * 3 + 2] = c.b;
            }
            writeFile(dir / (stem + ".palette.act"), act.data(), act.size());
            e.extra += ",\"palette\":\"" + jsonEscape(stem + ".palette.act") + "\"";
        }

        if(player && (extractFlags & FLAG_PLAYER_MASK))
        {
            // White = player color, the gray level gives the shade (4 shades in S2); transparent elsewhere
            std::vector<uint8_t> mask(static_cast<size_t>(w) * h * 4, 0);
            bool any = false;
            for(unsigned y = 0; y < h; ++y)
                for(unsigned x = 0; x < w; ++x)
                {
                    if(!player->isPlayerColor(x, y))
                        continue;
                    const uint8_t shade = player->getPlayerColorIdx(x, y);
                    uint8_t* p = &mask[(static_cast<size_t>(y) * w + x) * 4];
                    p[0] = p[1] = p[2] = static_cast<uint8_t>(255 - std::min<unsigned>(shade, 3) * 50);
                    p[3] = 255;
                    any = true;
                }
            if(any)
            {
                writePNG(dir / (stem + ".player.png"), w, h, 4, mask.data());
                e.extra += ",\"playerMask\":\"" + jsonEscape(stem + ".player.png") + "\"";
            }
        }
    }

    void extractPalette(const ArchivItem_Palette& pal, const bfs::path& dir, const std::string& stem, Entry& e)
    {
        // 16x16 swatches of 8x8 pixels + Photoshop .act (768 bytes RGB) + text listing
        constexpr unsigned cell = 8, size = 16 * cell;
        std::vector<uint8_t> rgba(size * size * 4);
        std::vector<uint8_t> act(768);
        std::ostringstream txt;
        for(unsigned i = 0; i < 256; ++i)
        {
            const ColorRGB c = pal.get(static_cast<uint8_t>(i));
            act[i * 3] = c.r;
            act[i * 3 + 1] = c.g;
            act[i * 3 + 2] = c.b;
            txt << i << "\t" << unsigned(c.r) << "\t" << unsigned(c.g) << "\t" << unsigned(c.b) << "\n";
            const unsigned cx = (i % 16) * cell, cy = (i / 16) * cell;
            for(unsigned y = 0; y < cell; ++y)
                for(unsigned x = 0; x < cell; ++x)
                {
                    uint8_t* p = &rgba[((cy + y) * size + cx + x) * 4];
                    p[0] = c.r;
                    p[1] = c.g;
                    p[2] = c.b;
                    p[3] = 255;
                }
        }
        e.file = stem + ".png";
        writePNG(dir / e.file, size, size, 4, rgba.data());
        writeFile(dir / (stem + ".act"), act.data(), act.size());
        writeFile(dir / (stem + ".palette.txt"), txt.str());
        if(pal.hasTransparency())
            e.extra = ",\"transparentIndex\":" + std::to_string(pal.getTransparentIdx());
    }

    void extractSound(const ArchivItem_Sound& snd, const bfs::path& dir, const std::string& stem, Entry& e)
    {
        switch(snd.getType())
        {
            case SoundType::Wave:
            {
                std::ostringstream s;
                if(dynamic_cast<const ArchivItem_Sound_Wave&>(snd).write(s, false) == 0)
                {
                    e.file = stem + ".wav";
                    writeFile(dir / e.file, s.str());
                }
                e.extra = ",\"sound\":\"wave\"";
                break;
            }
            case SoundType::Midi:
            {
                std::ostringstream s;
                if(snd.write(s) == 0)
                {
                    e.file = stem + ".mid";
                    writeFile(dir / e.file, s.str());
                }
                e.extra = ",\"sound\":\"midi\"";
                break;
            }
            case SoundType::XMidi:
            {
                auto xmi = clone(dynamic_cast<const ArchivItem_Sound_XMidi&>(snd));
                std::ostringstream raw;
                if(xmi->write(raw) == 0)
                    writeFile(dir / (stem + ".xmi"), raw.str());
                // Standard MIDI file from the first track (what the game plays)
                if(xmi->getNumTracks() > 0)
                {
                    ArchivItem_Sound_Midi midi;
                    midi.addTrack(xmi->getMidiTrack(0));
                    midi.setPPQ(xmi->getPPQN());
                    std::ostringstream s;
                    if(midi.write(s) == 0)
                    {
                        e.file = stem + ".mid";
                        writeFile(dir / e.file, s.str());
                    }
                }
                e.extra = ",\"sound\":\"xmidi\"";
                break;
            }
            default:
            {
                const auto* other = dynamic_cast<const ArchivItem_Sound_Other*>(&snd);
                if(!other)
                    break;
                const char* ext = snd.getType() == SoundType::OGG ? ".ogg" : snd.getType() == SoundType::MP3 ? ".mp3" : ".bin";
                e.file = stem + ext;
                writeFile(dir / e.file, other->getData().data(), other->getData().size());
                e.extra = ",\"sound\":\"other\"";
            }
        }
    }

    static std::string mapHeaderJson(const ArchivItem_Map_Header& h)
    {
        std::ostringstream js;
        js << "{\"name\":\"" << jsonEscape(cp1252ToUtf8(h.getName())) << "\",\"author\":\""
           << jsonEscape(cp1252ToUtf8(h.getAuthor())) << "\",\"width\":" << h.getWidth() << ",\"height\":"
           << h.getHeight() << ",\"gfxSet\":" << unsigned(h.getGfxSet()) << ",\"players\":" << unsigned(h.getNumPlayers())
           << ",\"hq\":[";
        for(unsigned p = 0; p < ArchivItem_Map_Header::maxPlayers; ++p)
        {
            uint16_t x, y;
            h.getPlayerHQ(p, x, y);
            js << (p ? "," : "") << "[" << x << "," << y << "]";
        }
        js << "]}\n";
        return js.str();
    }

    void extractMap(const ArchivItem_Map& map, const bfs::path& parent, const std::string& stem, Entry& e)
    {
        static const char* layerNames[] = {"altitude",   "terrain1",    "terrain2", "roads",         "objectIndex",
                                           "objectType", "animals",     "unknown7", "buildingQuality", "unknown9",
                                           "unknown10",  "resources",   "shadows",  "lakes",         "reservations",
                                           "owner"};
        const bfs::path dir = parent / (stem + ".map");
        bfs::create_directories(dir);
        e.file = stem + ".map/";
        const ArchivItem_Map_Header& h = map.getHeader();
        writeFile(dir / "header.json", mapHeaderJson(h));
        const unsigned w = h.getWidth(), ht = h.getHeight();
        e.extra = ",\"width\":" + std::to_string(w) + ",\"height\":" + std::to_string(ht);
        for(unsigned l = 0; l < 16; ++l)
        {
            const auto layer = static_cast<MapLayer>(l);
            if(!map.hasLayer(layer))
                continue;
            const auto& data = map.getLayer(layer);
            if(data.size() < static_cast<size_t>(w) * ht)
                continue;
            writeFile(dir / (std::string(layerNames[l]) + ".bin"), data.data(), static_cast<size_t>(w) * ht);
            if(layer == MapLayer::Terrain1 || layer == MapLayer::Terrain2 || layer == MapLayer::ObjectType
               || layer == MapLayer::Resources || layer == MapLayer::Animals)
            {
                // Categorical layers: one distinct color per value (golden angle hue), 0 = black
                std::vector<uint8_t> rgba(static_cast<size_t>(w) * ht * 4);
                for(size_t i = 0; i < static_cast<size_t>(w) * ht; ++i)
                {
                    const uint8_t v = data[i];
                    uint8_t* p = &rgba[i * 4];
                    p[3] = 255;
                    if(v == 0)
                    {
                        p[0] = p[1] = p[2] = 0;
                        continue;
                    }
                    const float hue = std::fmod(v * 137.508f, 360.f) / 60.f;
                    const float x = 1.f - std::fabs(std::fmod(hue, 2.f) - 1.f);
                    float r = 0, g = 0, b = 0;
                    switch(static_cast<int>(hue))
                    {
                        case 0: r = 1, g = x; break;
                        case 1: r = x, g = 1; break;
                        case 2: g = 1, b = x; break;
                        case 3: g = x, b = 1; break;
                        case 4: r = x, b = 1; break;
                        default: r = 1, b = x; break;
                    }
                    p[0] = static_cast<uint8_t>(60 + r * 180);
                    p[1] = static_cast<uint8_t>(60 + g * 180);
                    p[2] = static_cast<uint8_t>(60 + b * 180);
                }
                writePNG(dir / (std::string(layerNames[l]) + ".png"), w, ht, 4, rgba.data());
            } else
            {
                // Numeric layers: stretched gray levels
                uint8_t lo = 255, hi = 0;
                for(size_t i = 0; i < static_cast<size_t>(w) * ht; ++i)
                {
                    lo = std::min(lo, data[i]);
                    hi = std::max(hi, data[i]);
                }
                std::vector<uint8_t> gray(static_cast<size_t>(w) * ht);
                for(size_t i = 0; i < gray.size(); ++i)
                    gray[i] = hi > lo ? static_cast<uint8_t>((data[i] - lo) * 255 / (hi - lo)) : 0;
                writePNG(dir / (std::string(layerNames[l]) + ".png"), w, ht, 1, gray.data());
            }
        }
    }
};

// ---------------------------------------------------------------------------------------------------------------
// Overrides: edited RGBA images -> original item types -> BMP files that RTTR loads from <userdata>/LSTS/<FILE>/

/// Map RGBA pixels to palette indices for a bitmap of the given type
std::vector<uint8_t> quantize(const std::vector<uint8_t>& rgba, const ArchivItem_Palette& pal, BobType type)
{
    const uint8_t transparent = pal.hasTransparency() ? pal.getTransparentIdx() : ArchivItem_Palette::DEFAULT_TRANSPARENT_IDX;
    constexpr unsigned plStart = 128, plEnd = plStart + ArchivItem_Bitmap_Player::numPlayerClrs;
    std::map<uint32_t, uint8_t> exact; // first index of each color, player colors first for player bitmaps
    auto key = [](ColorRGB c) { return (uint32_t(c.r) << 16) | (uint32_t(c.g) << 8) | c.b; };
    // TRANSPARENT_COLOR marks transparency in the BMP files RTTR reads: never use it for a visible pixel
    const auto usable = [&](unsigned i) { return i != transparent && pal.get(static_cast<uint8_t>(i)) != TRANSPARENT_COLOR; };
    if(type == BobType::BitmapPlayer)
        for(unsigned i = plStart; i < plEnd; ++i)
            if(usable(i))
                exact.emplace(key(pal.get(static_cast<uint8_t>(i))), static_cast<uint8_t>(i));
    for(unsigned i = 0; i < 256; ++i)
        if(usable(i))
            exact.emplace(key(pal.get(static_cast<uint8_t>(i))), static_cast<uint8_t>(i));

    std::map<uint32_t, uint8_t> nearestCache;
    auto nearest = [&](uint32_t k) {
        const auto it = nearestCache.find(k);
        if(it != nearestCache.end())
            return it->second;
        const int r = (k >> 16) & 0xFF, g = (k >> 8) & 0xFF, b = k & 0xFF;
        int best = -1;
        long bestDist = 0;
        for(unsigned i = 0; i < 256; ++i)
        {
            // Never pick the transparent color, and only pick player colors for player bitmaps
            if(!usable(i) || (type != BobType::BitmapPlayer && i >= plStart && i < plEnd))
                continue;
            const ColorRGB c = pal.get(static_cast<uint8_t>(i));
            const long d = long(c.r - r) * (c.r - r) + long(c.g - g) * (c.g - g) + long(c.b - b) * (c.b - b);
            if(best < 0 || d < bestDist)
            {
                best = static_cast<int>(i);
                bestDist = d;
            }
        }
        return nearestCache[k] = static_cast<uint8_t>(best);
    };

    std::vector<uint8_t> out(rgba.size() / 4);
    for(size_t i = 0; i < out.size(); ++i)
    {
        const uint8_t* p = &rgba[i * 4];
        if(p[3] < 128)
            out[i] = transparent;
        else if(type == BobType::BitmapShadow)
            out[i] = nearest(0); // Shadows only tell where the shadow is: use the darkest color
        else
        {
            const uint32_t k = (uint32_t(p[0]) << 16) | (uint32_t(p[1]) << 8) | p[2];
            const auto it = exact.find(k);
            out[i] = it != exact.end() ? it->second : nearest(k);
        }
    }
    return out;
}

const char* overrideTypeSuffix(BobType t)
{
    switch(t)
    {
        case BobType::BitmapPlayer: return ".player";
        case BobType::BitmapRLE: return ".rle";
        case BobType::BitmapShadow: return ".shadow";
        default: return "";
    }
}

bool readFileBytes(const std::string& path, std::vector<uint8_t>& data)
{
    std::ifstream f(path, std::ios::binary);
    if(!f)
        return false;
    data.assign(std::istreambuf_iterator<char>(f), std::istreambuf_iterator<char>());
    return true;
}

/// Create one override file. Returns true on success.
bool writeOverride(const Archiv& archive, bool isBobFile, const std::string& itemPath, unsigned w, unsigned h, int nx,
                   int ny, const std::vector<uint8_t>& rgba, const ArchivItem_Palette& defaultPal, const bfs::path& outDir)
{
    // Resolve the item: "i" or "i/k" (k inside the BOB or font at index i)
    std::vector<unsigned> idx;
    {
        std::istringstream ss(itemPath);
        std::string part;
        while(std::getline(ss, part, '/'))
            idx.push_back(static_cast<unsigned>(std::stoul(part)));
    }
    if(idx.empty() || idx.size() > 2)
    {
        logStream << itemPath << ": invalid item path\n";
        return false;
    }
    const ArchivItem* item = archive[idx[0]];
    bfs::path dir = outDir;
    if(idx.size() == 2)
    {
        const auto* sub = dynamic_cast<const Archiv*>(item);
        if(!sub)
        {
            logStream << itemPath << ": not an archive\n";
            return false;
        }
        if(item->getBobType() == BobType::Font)
        {
            const auto& font = dynamic_cast<const ArchivItem_Font&>(*item);
            dir /= std::to_string(idx[0]) + ".dx" + std::to_string(font.getDx()) + ".dy" + std::to_string(font.getDy())
                   + (font.isUnicode ? ".fonx" : ".fon");
        } else if(!(item->getBobType() == BobType::Bob && isBobFile && idx[0] == 0))
        {
            logStream << itemPath << ": this kind of nested item cannot be overridden\n";
            return false;
        }
        item = (*sub)[idx[1]];
    }
    const auto* orig = dynamic_cast<const ArchivItem_BitmapBase*>(item);
    if(!orig)
    {
        logStream << itemPath << ": not an image\n";
        return false;
    }
    if(w == 0 || h == 0 || w > 4096 || h > 4096 || rgba.size() != size_t(w) * h * 4)
    {
        logStream << itemPath << ": invalid image size\n";
        return false;
    }
    const BobType type = orig->getBobType();
    const ArchivItem_Palette& pal = orig->getPalette() ? *orig->getPalette() : defaultPal;
    const std::vector<uint8_t> indices = quantize(rgba, pal, type);

    std::unique_ptr<ArchivItem_BitmapBase> bmp = getAllocator().create<ArchivItem_BitmapBase>(type);
    int ec = ErrorCode::UNSUPPORTED_FORMAT;
    if(auto* pl = dynamic_cast<ArchivItem_Bitmap_Player*>(bmp.get()))
        ec = pl->create(static_cast<uint16_t>(w), static_cast<uint16_t>(h), indices.data(), static_cast<uint16_t>(w),
                        static_cast<uint16_t>(h), TextureFormat::Paletted, &pal, 128);
    else if(auto* b = dynamic_cast<baseArchivItem_Bitmap*>(bmp.get()))
        ec = b->create(static_cast<uint16_t>(w), static_cast<uint16_t>(h), indices.data(), static_cast<uint16_t>(w),
                       static_cast<uint16_t>(h), TextureFormat::Paletted, &pal);
    if(ec != 0)
    {
        logStream << itemPath << ": " << getErrorString(ec) << "\n";
        return false;
    }
    bmp->setNx(static_cast<int16_t>(nx));
    bmp->setNy(static_cast<int16_t>(ny));

    bfs::create_directories(dir);
    const bfs::path file = dir / (std::to_string(idx.back()) + overrideTypeSuffix(type) + ".nx" + std::to_string(nx)
                                  + ".ny" + std::to_string(ny) + ".bmp");
    Archiv items;
    items.push(std::move(bmp));
    ec = write(file, items, &pal);
    if(ec != 0)
    {
        logStream << itemPath << ": cannot write " << file.string() << ": " << getErrorString(ec) << "\n";
        return false;
    }
    ++numWritten;
    return true;
}

std::unique_ptr<ArchivItem_Palette> loadPalette(const std::string& path)
{
    Archiv archive;
    if(!path.empty() && load(path, archive) == 0)
    {
        for(unsigned i = 0; i < archive.size(); ++i)
        {
            if(const auto* pal = dynamic_cast<const ArchivItem_Palette*>(archive[i]))
                return clone(*pal);
            // LBM images carry their own palette
            if(const auto* bmp = dynamic_cast<const ArchivItem_BitmapBase*>(archive[i]))
                if(bmp->getPalette())
                    return clone(*bmp->getPalette());
        }
        logStream << "No palette found in " << path << ", using the built-in PAL5\n";
    } else if(!path.empty())
        logStream << "Cannot load the palette " << path << ", using the built-in PAL5\n";

    archive.clear();
    if(load(S2X_DEFAULT_PALETTE, archive) == 0)
        if(const auto* pal = dynamic_cast<const ArchivItem_Palette*>(archive[0]))
            return clone(*pal);
    return nullptr;
}

} // namespace

extern "C" {
int s2x_extract(const char* inFile, const char* outDir, const char* paletteFile, int flags);
int s2x_overrides(const char* inFile, const char* paletteFile, const char* jobsFile, const char* outDir);
const char* s2x_log();
const char* s2x_version();

EMSCRIPTEN_KEEPALIVE int s2x_extract(const char* inFile, const char* outDir, const char* paletteFile, int flags)
{
    logStream.str("");
    logStream.clear();
    numWritten = 0;
    extractFlags = flags;
    int result;
    try
    {
        const auto palette = loadPalette(paletteFile ? paletteFile : "");
        if(!palette)
        {
            lastLog = "No palette available\n";
            return -1;
        }
        Archiv archive;
        const int err = load(inFile, archive, palette.get());
        if(err != 0)
        {
            logStream << "Cannot read " << inFile << ": " << getErrorString(err) << "\n";
            result = -2;
        } else
        {
            Extractor(*palette).extractArchive(archive, outDir);
            result = numWritten;
        }
    } catch(const std::exception& ex)
    {
        logStream << "Error: " << ex.what() << "\n";
        result = -3;
    }
    lastLog = logStream.str();
    return result;
}

EMSCRIPTEN_KEEPALIVE int s2x_overrides(const char* inFile, const char* paletteFile, const char* jobsFile, const char* outDir)
{
    logStream.str("");
    logStream.clear();
    numWritten = 0;
    int result;
    try
    {
        const auto palette = loadPalette(paletteFile ? paletteFile : "");
        Archiv archive;
        const int err = palette ? load(inFile, archive, palette.get()) : ErrorCode::PALETTE_MISSING;
        if(err != 0)
        {
            logStream << "Cannot read " << inFile << ": " << getErrorString(err) << "\n";
            result = -2;
        } else
        {
            std::string ext = bfs::path(inFile).extension().string();
            std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return std::tolower(c); });
            std::ifstream jobs(jobsFile);
            std::string line;
            int failed = 0;
            while(std::getline(jobs, line))
            {
                if(line.empty())
                    continue;
                std::istringstream ls(line);
                std::string itemPath, rgbaFile;
                unsigned w = 0, h = 0;
                int nx = 0, ny = 0;
                std::getline(ls, itemPath, '\t');
                ls >> w >> h >> nx >> ny;
                ls.ignore(1);
                std::getline(ls, rgbaFile);
                std::vector<uint8_t> rgba;
                if(!readFileBytes(rgbaFile, rgba))
                {
                    logStream << itemPath << ": missing pixels\n";
                    ++failed;
                    continue;
                }
                try
                {
                    if(!writeOverride(archive, ext == ".bob", itemPath, w, h, nx, ny, rgba, *palette, outDir))
                        ++failed;
                } catch(const std::exception& ex)
                {
                    logStream << itemPath << ": " << ex.what() << "\n";
                    ++failed;
                }
            }
            result = failed && !numWritten ? -4 : numWritten;
        }
    } catch(const std::exception& ex)
    {
        logStream << "Error: " << ex.what() << "\n";
        result = -3;
    }
    lastLog = logStream.str();
    return result;
}

EMSCRIPTEN_KEEPALIVE const char* s2x_log()
{
    return lastLog.c_str();
}

EMSCRIPTEN_KEEPALIVE const char* s2x_version()
{
    return "s2extract 1.1 (libsiedler2)";
}
}

#ifndef __EMSCRIPTEN__
// Native command line for testing: s2extract <file> <outDir> [palette]
int main(int argc, char** argv)
{
    if(argc >= 5 && std::string(argv[1]) == "--overrides")
    {
        // s2extract --overrides <file> <jobsFile> <outDir> [palette]
        const int n = s2x_overrides(argv[2], argc > 5 ? argv[5] : "", argv[3], argv[4]);
        std::fputs(s2x_log(), stderr);
        std::printf("%d files written\n", n);
        return n < 0 ? 1 : 0;
    }
    if(argc < 3)
    {
        std::fprintf(stderr, "Usage: %s <file> <outDir> [palette]\n       %s --overrides <file> <jobsFile> <outDir> [palette]\n", argv[0], argv[0]);
        return 1;
    }
    const int n = s2x_extract(argv[1], argv[2], argc > 3 ? argv[3] : "", FLAG_PLAYER_MASK);
    std::fputs(s2x_log(), stderr);
    std::printf("%d files written\n", n);
    return n < 0 ? 1 : 0;
}
#endif
