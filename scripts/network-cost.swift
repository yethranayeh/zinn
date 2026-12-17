// Prints how macOS rates the current network path: "expensive", "constrained" or "normal".
import Foundation
import Network

let monitor = NWPathMonitor()
let answered = DispatchSemaphore(value: 0)
var rating = "normal"
monitor.pathUpdateHandler = { path in
  if path.isExpensive {
    rating = "expensive"
  } else if path.isConstrained {
    rating = "constrained"
  }
  answered.signal()
}
monitor.start(queue: DispatchQueue(label: "network-cost"))
if answered.wait(timeout: .now() + 2) == .timedOut {
  rating = "unknown"
}
print(rating)
