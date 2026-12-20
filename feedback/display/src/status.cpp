#include "status.hpp"

#include <ArduinoJson.h>
#include <string.h>

static State stateFrom(const char* s) {
  static const struct { const char* name; State state; } states[] = {
      {"idle", State::Idle},         {"starting", State::Starting}, {"rec", State::Rec},
      {"stopping", State::Stopping}, {"error", State::Error},       {"off", State::Off},
  };
  for (const auto& entry : states)
    if (s && strcmp(s, entry.name) == 0) return entry.state;
  return State::Unknown;
}

static void copy(char* dst, size_t n, const char* src) {
  strncpy(dst, src ? src : "", n - 1);
  dst[n - 1] = '\0';
}

bool parseStatus(const char* line, Status& out) {
  JsonDocument doc;
  if (deserializeJson(doc, line) || doc["v"] != 1) return false;
  State state = stateFrom(doc["state"]);
  if (state == State::Unknown) return false;

  Status s;
  s.state = state;
  s.slam = doc["mode"] == "slam";
  s.t = doc["t"] | 0u;
  s.hold = doc["hold"] | 0u;
  s.sizeMb = doc["size"] | 0u;
  s.rateKb = doc["rate"] | 0u;
  s.freeMb = doc["free"] | 0u;
  s.totalMb = doc["total"] | 0u;
  s.leftMin = doc["left"] | 0u;
  s.lidar = doc["lidar"] | -1;
  s.hasTemp = doc["temp"].is<float>();
  s.temp = doc["temp"] | 0.0f;
  s.count = doc["n"] | 0u;
  copy(s.msg, sizeof s.msg, doc["msg"]);
  copy(s.warn, sizeof s.warn, doc["warn"]);
  out = s;
  return true;
}
