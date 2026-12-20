#include "select_probe.hpp"
#include <cassert>
#include <chrono>
#include <cstdio>
#include <initializer_list>

int main() {
    using namespace std::chrono;
    const iidx::SelectProbe::Clock::time_point origin{};
    for (auto ordinary : {2,5}) {
        auto slow = duration_cast<milliseconds>(seconds(ordinary)).count();
        // Model the exact callback gating: no queued frame, and a brief
        // false SELECT at t=0 leaves the worker in the regular patrol.
        for (int phase=1; phase<500; ++phase) {
            iidx::SelectProbe p;
            p.observed(origin);
            auto recover=[&](auto m) { return m>=phase; };
            int old=-1,new_time=-1,probes=0;
            for (int m=17; m<=2*slow; m+=17) {
                bool tick=m>=slow;
                bool eligible=new_time<0 && (tick || p.matches_early(origin+milliseconds(m),true,true,[&]{
                    ++probes; return recover(m);
                }));
                if (tick && old<0 && recover(m)) old=m;
                if (eligible && new_time<0 && recover(m)) new_time=m;
                if (new_time>=0 && old>=0) break;
            }
            assert(old>=slow && new_time>=phase && new_time-phase<=204 && probes<=4);
        }
    }
    iidx::SelectProbe p;
    int reads=0;
    auto negative=[&]{ ++reads; return false; };
    assert(!p.matches_early(origin,false,true,negative));
    assert(!p.matches_early(origin,true,false,negative));
    assert(reads==0);
    assert(!p.matches_early(origin,true,true,negative) && reads==1);
    assert(!p.matches_early(origin+milliseconds(199),true,true,negative) && reads==1);
    assert(!p.matches_early(origin+milliseconds(200),true,true,negative) && reads==2);
    std::puts("PASS: 998 recovery cases at nominal 60fps; only positive SELECT candidates get early frames, disabled / PLAY / WAIT never probe");
}
