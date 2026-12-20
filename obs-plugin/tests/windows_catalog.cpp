#include "song_catalog.hpp"
#include <iostream>

int main(int argc, char **argv) {
    iidx::SongCatalog catalog;
    // A UTF-8 wave dash used in the live BPM field was rejected by json-c 0.18
    // strict mode; the Japanese title is unescaped, too.
    const std::string song =
        R"([{"key":"utf8","title":"練習","bpm":"140〜145","SP":{"H":{"level":7,"notes":400}}}])";
    if (argc != 2 || !catalog.load_from_json_bytes(song) || catalog.size() != 1 ||
        catalog.load_from_json_bytes(song.substr(0, song.size()-1)) ||
        catalog.load_from_json_bytes(song + "junk") ||
        catalog.load_from_json_bytes("<html>invalid</html>") ||
        catalog.load_from_json_bytes(std::string("[\"") + char(0xff) + "\"]") ||
        catalog.size() != 1 ||
        !catalog.load_from_file(argv[1]) || catalog.size() < 2000) {
        std::cerr << "Strict UTF-8 catalog regression\n";
        return 1;
    }
    std::cout << "Loaded " << catalog.size() << " songs from the full UTF-8 catalog\n";
}
