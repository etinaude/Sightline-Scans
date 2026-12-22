#include "status.hpp"

#include <ArduinoJson.h>
#include <string.h>

// In State's order.
static const char* const STATE_NAMES[] = {"unknown",  "idle",  "starting", "rec",
                                          "stopping", "error", "off"};

const char* stateName(State s) { return STATE_NAMES[(int)s]; }

static State stateFrom(const char* name) {
  for (int i = 0; name && i <= (int)State::Off; ++i)
    if (strcmp(name, STATE_NAMES[i]) == 0) return (State)i;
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
