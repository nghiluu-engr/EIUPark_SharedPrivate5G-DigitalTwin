# Park-5G Model

![REV WIC logo](docs/images/rev-wic-logo.png)

### Shared Private 5G-as-a-Service for Industrial Parks and Network Digital Twin

A proposed shared Private 5G architecture for smart manufacturing, combining PNI-NPN, two-dimensional traffic isolation, local edge computing, SLA-aware admission control, and a millisecond-resolution Network Digital Twin.

---

## 1. Project Overview

**Park-5G** explores how multiple small and medium-sized enterprises (SMEs) in an industrial park can share a private 5G infrastructure instead of independently deploying and operating a complete private network.

The proposal follows a **Public Network Integrated Non-Public Network (PNI-NPN)** model. A mobile network operator provides and operates the licensed radio and 5G core infrastructure; the industrial-park operator coordinates participating factories and passive infrastructure; and each SME subscribes to connectivity according to its devices, coverage area, and service-level requirements.

The technical focus is not simply providing 5G connectivity. Park-5G addresses the coexistence of different industrial traffic types on shared infrastructure while preserving separation between tenants and checking the impact of new devices before admitting them.

### The problem

Industrial factories increasingly combine:

- **AI quality-inspection cameras**, which generate sustained, high-volume uplink video;
- **Automated Guided Vehicles (AGVs)**, which exchange time-sensitive control and positioning messages;
- **Industrial IoT sensors**, which generate large numbers of small, periodic or event-driven messages;
- **Inspection drones**, which may need video and control traffic at the same time.

These workloads have different bandwidth, latency, reliability, and connectivity requirements. Wi-Fi, public 4G/LTE, Ethernet, NB-IoT, and LoRaWAN remain useful in suitable scenarios, but no single one of them necessarily addresses the combined requirements of mobile, bandwidth-intensive, low-latency, multi-tenant factory applications.

Park-5G proposes a shared 5G service model that lets SMEs access differentiated connectivity without each SME owning a complete gNodeB and 5G Core deployment.

## 2. Main Design Principles

### 2.1 Shared PNI-NPN / 5G-as-a-Service

The proposed operating model has three parties:

| Participant | Proposed responsibility |
|---|---|
| Mobile Network Operator (MNO) | Provides licensed spectrum access and operates the gNodeB, 5G Core functions, and local UPF. |
| Industrial-park operator | Coordinates SME participation, provides passive infrastructure and suitable equipment locations, and supports commissioning. |
| SME tenants | Subscribe according to device inventory, operating area, and required SLA; connect legacy equipment through 5G CPEs or gateways where appropriate. |

The commercial concept shifts part of the SME's network cost from individual **CAPEX** to a recurring **OPEX** service fee. The economic model in the proposal evaluates shared cost across different cluster sizes and assumptions; it is a model, not a commercial price quotation.

### 2.2 Two-dimensional traffic separation

Park-5G separates traffic along two independent dimensions:

1. **By service type:** S-NSSAI identifies the service slice and its performance intent.
2. **By enterprise:** a separate DNN and corresponding routing/security configuration identify each SME's data network.

This means a flow belongs both to a tenant and to a service class. The intended outcome is to prevent one factory's traffic from crossing into another factory's data domain while allowing different industrial workloads to share the physical network.

![Two-dimensional separation by DNN and S-NSSAI, with Network Digital Twin](docs/images/fig-02-dual-isolation-and-digital-twin.png)

### 2.3 Service classes and industrial workloads

| Service class | Example workload | Design intent |
|---|---|---|
| eMBB | AI inspection camera and drone video | High uplink throughput |
| URLLC | AGV and drone control | Low and predictable latency, reliability |
| mMTC | Warehouse, cold-storage, and environmental sensors | Large device population and efficient small-message connectivity |

A drone may require both a high-throughput video flow and a separate control flow. The proposal therefore treats application traffic according to its service needs rather than assuming that one device maps to only one traffic class.

![Industrial devices mapped to service slices](docs/images/fig-11-industrial-device-slice-mapping.png)

## 3. Four-Layer System Architecture

The proposed architecture is organized into four layers, from factory devices to the Network Digital Twin.

![Park-5G four-layer architecture](docs/images/fig-07-four-layer-park5g-architecture.png)

### Layer 1 — Factory device layer

This layer contains the industrial endpoints belonging to participating SMEs: AI cameras, AGVs, sensors, and inspection drones. Device subscription profiles determine the allowed S-NSSAI and DNN combinations.

### Layer 2 — Shared Radio Access Network

A shared gNodeB provides radio access for the factory cluster. The proposal highlights uplink-oriented traffic, QoS treatment, and resource allocation as important design considerations because camera and drone video can create substantial uplink demand.

The radio layer is part of the intended real deployment architecture. The initial software PoC does **not** reproduce physical-layer or MAC-layer radio scheduling.

![Uplink resource management concept](docs/images/fig-09-uplink-resource-management.png)

### Layer 3 — 5G Core and Local MEC

The core and edge layer separates control-plane and user-plane responsibilities. The proposed topology includes AMF and SMF control functions, a local UPF for user traffic, and separate MEC environments or routing domains for participating factories.

Local breakout is intended to keep industrial traffic within the industrial park and route it to the corresponding factory's edge environment.

![5G core and local MEC topology](docs/images/fig-10-5g-core-and-local-mec-topology.png)

### Layer 4 — Network Digital Twin

The Digital Twin is an operational decision-support layer outside the production payload path. It consumes network metadata and aggregate KPIs—such as packet timestamps and sizes, traffic load, RTT, packet loss, and queue state—rather than inspecting factory production payloads.

It replays traffic at a **1 ms time step** to evaluate bursts that may be hidden by per-second averages, estimates SLA risk, and supports a human-reviewed decision before network expansion or configuration changes.

![Digital Twin data collection and synchronization](docs/images/fig-16-digital-twin-data-collection.png)

![Digital Twin simulation and experimental validation](docs/images/fig-17-digital-twin-simulation-validation.png)

## 4. Traffic Engineering and SLA Protection

### 4.1 Uplink budget

The proposal models the useful application-layer uplink capacity as `C` and reserves a fraction `h = 15%`, giving an available budget:

```text
B = (1 - h) × C
```

The offered load includes camera video, AGV messages, and sensor traffic. The design checks both average traffic and short synchronized bursts. The proposal includes illustrative capacity scenarios, including a 80 Mbps useful-capacity case and a 100 Mbps case; these are modeled scenarios, not measurements from a deployed 5G network.

### 4.2 Finite queues and scheduling

A single FIFO queue can allow a burst of large video frames to delay short AGV control messages. The proposed model therefore separates traffic into service queues with finite buffers and evaluates class-aware scheduling.

The experimental queue weights described in the proposal are:

| Traffic class | Weight |
|---|---:|
| Video / eMBB | 0.90 |
| AGV / URLLC | 0.06 |
| IoT / mMTC | 0.04 |

Unused capacity is redistributed in the order **AGV → IoT → Video**. These weights are initial experimental parameters, not a claim about a standardized 5G scheduler. Adaptive weights are listed as future work.

![FIFO compared with class-based service queues](docs/images/fig-13-fifo-vs-class-based-queuing.png)

When resources are insufficient, the proposal considers traffic shaping or rate limiting for non-time-critical traffic, controlled packet dropping by class, and fallback connectivity for suitable low-rate sensors.

![Congestion handling and fallback policy](docs/images/fig-14-congestion-handling-policy.png)

### 4.3 Admission Control

A proposed new device, camera, or SME is evaluated before it is admitted. The decision process considers the requested service class, expected traffic and burst behavior, current network and MEC resources, tenant authorization, and the remaining SLA budget.

The proposal defines seven simultaneous design checks:

1. Uplink traffic remains within the available capacity budget.
2. URLLC 95th-percentile RTT remains below the proposed 20 ms threshold.
3. Packet loss remains below the proposed 0.1% threshold.
4. Video throughput meets the application requirement.
5. AI inspection false-negative performance remains within its application limit.
6. Sensor messages meet their delivery-deadline requirement.
7. Cross-tenant access remains blocked (`E_access = 0`).

If a configuration fails a required check, the proposed system should reject or defer the expansion rather than silently degrade existing services. The decision is subject to human oversight.

![Admission control workflow](docs/images/fig-15-admission-control-workflow.png)

## 5. Network Digital Twin Workflow

The proposed closed loop connects the network/testbed, telemetry, simulation, and admission-control process:

1. Collect configuration, packet-level metadata, and aggregate performance indicators.
2. Normalize records by tenant and service class.
3. Replay traffic with a 1 ms simulation step and finite class queues.
4. Estimate latency, packet loss, and SLA risk under a proposed change.
5. Compare predictions against testbed measurements.
6. Recommend accept, degrade, or reject; apply changes only through the controlled operational process.

The validation plan includes repeated paired runs and out-of-sample checks. It proposes metrics such as `MAE95` for P95 latency prediction error, a 95% Wilson confidence bound for packet-loss risk, and `p_sai` for the rate of false admission decisions. If the out-of-sample false-admission rate is non-zero, the proposal calls for pausing expansion approval and recalibrating the model.

![Digital Twin model validation and decision flow](docs/images/fig-18-model-validation-decision-flow.png)

## 6. Proposed Proof of Concept

The technical proposal describes a Linux-based PoC for **four simulated factories**, each generating three traffic categories: AI camera video, AGV control, and IoT sensor messages.

| Component | Proposed PoC role |
|---|---|
| Open5GS | 5G Core network implementation |
| UERANSIM | Simulated gNodeB and UE endpoints |
| Linux `tc` | IP-layer bottleneck emulation, traffic shaping, and queue experiments |
| Local MEC service | Local admission-control service |
| Web Digital Twin | Factory status, KPI visualization, scenario evaluation, and admission-control interface |

**Important scope limitation:** UERANSIM does not emulate physical radio resources. Linux `tc` is used to emulate an IP-layer bandwidth bottleneck. This PoC can investigate connectivity, DNN/routing isolation, queueing, traffic shaping, admission-control logic, and Digital Twin behavior. It cannot by itself validate real RAN slicing, PRB scheduling, PHY/MAC performance, radio coverage, or commercial 5G latency.

![Proposed four-factory PoC testbed](docs/images/fig-19-four-factory-poc-testbed.png)

### 90-day proposed validation roadmap

| Period | Focus | Planned activities |
|---|---|---|
| Days 1–30 | Connectivity and isolation | Deploy Open5GS and UERANSIM; model four factories; configure two DNNs and Linux `tc`; verify connectivity and cross-tenant blocking. |
| Days 31–60 | Load and queue experiments | Increase concurrent factories and cameras; compare FIFO, priority queues, and priority queues with Admission Control; measure throughput, RTT, P95/P99, jitter, and packet loss; calibrate the 1 ms model. |
| Days 61–90 | Digital Twin integration | Integrate the Web Digital Twin; add monitoring and congestion alerts; connect the controlled Admission Control loop; perform out-of-sample validation and prepare the PoC demonstration. |

These are planned stages in the proposal. They should not be interpreted as completed milestones unless the repository includes corresponding implementation and test evidence.

## 7. Economic and Deployment Considerations

The shared-infrastructure model is intended to reduce the amount of infrastructure each SME must purchase independently. The proposal models a 10-SME cluster and estimates a **45%–84% reduction in initial capital per SME** under its stated scenarios, before accounting for any additional site or capacity expansion. The model identifies approximately four to five SMEs as a useful cluster range under conservative assumptions.

These values are scenario-based estimates, not measured savings or binding service prices. Actual feasibility depends on operator quotations, site layout, licensed spectrum arrangements, radio coverage, capacity, power, backhaul, MEC resources, and operating costs.

The proposal assumes lawful spectrum use and deployment with a licensed telecommunications operator. It does not propose unauthorized radio transmission.

## 8. Limitations and Future Work

### Current proposal and PoC limitations

- The architecture is a proposal; diagrams describe the intended design, not an already deployed commercial network.
- Traffic and economic values are modeled assumptions for controlled scenarios and must be calibrated using factory measurements.
- Open5GS/UERANSIM plus Linux `tc` validates selected core/IP-layer behaviors, not real radio scheduling or end-to-end 5G SA performance.
- Real-world PNI-NPN deployment requires an operator partner, licensed spectrum, suitable gNodeB and local UPF infrastructure, and participating factories.

### Future directions

- Extend the PoC from four simulated factories to a cluster of 5–15 SMEs.
- Validate the design on a real 5G SA PNI-NPN testbed with an operator.
- Evaluate indoor-factory coverage, handover, AGV performance, sensor energy, and AI inspection quality using real equipment and data.
- Move from fixed queue weights toward adaptive slicing based on queue state and Digital Twin traffic forecasts.
- Improve the joint optimization of video bitrate, sensor reporting schedules, and admission decisions while preserving application constraints.

## 9. Repository Visual Documentation

All 19 technical figures from the project proposal are included below. The figures are original project diagrams extracted from the supplied technical document. They illustrate the proposed architecture, design assumptions, analytical models, and validation plan; they do not imply that every component has already been implemented or experimentally validated.

### Figure 1 — Wi-Fi and LTE limitations

![Wi-Fi and LTE limitations for industrial automation](docs/images/fig-01-wifi-and-lte-limitations.png)

### Figure 2 — Two-dimensional isolation and Digital Twin

![Two-dimensional isolation and Digital Twin placement](docs/images/fig-02-dual-isolation-and-digital-twin.png)

### Figure 3 — Shared infrastructure economic model

![Shared infrastructure and economic model](docs/images/fig-03-shared-infrastructure-economic-model.png)

### Figure 4 — Design KPIs

![Design KPIs and evaluation targets](docs/images/fig-04-design-kpis.png)

### Figure 5 — Connectivity technology comparison

![Connectivity technology comparison](docs/images/fig-05-technology-comparison.png)

### Figure 6 — Industrial traffic and SLA profiles

![Industrial traffic profiles and SLA requirements](docs/images/fig-06-industrial-traffic-and-sla-profiles.png)

### Figure 7 — Four-layer Park-5G architecture

![Four-layer Park-5G architecture](docs/images/fig-07-four-layer-park5g-architecture.png)

### Figure 8 — 3GPP network interface architecture

![3GPP core and interface architecture](docs/images/fig-08-3gpp-network-interface-architecture.png)

### Figure 9 — Uplink resource management

![Uplink resource management](docs/images/fig-09-uplink-resource-management.png)

### Figure 10 — 5G Core and Local MEC topology

![5G Core and Local MEC topology](docs/images/fig-10-5g-core-and-local-mec-topology.png)

### Figure 11 — Industrial device-to-slice mapping

![Industrial device-to-slice mapping](docs/images/fig-11-industrial-device-slice-mapping.png)

### Figure 12 — SME sharing and CAPEX model

![SME sharing and CAPEX model](docs/images/fig-12-sme-sharing-and-capex-model.png)

### Figure 13 — FIFO versus class-based queueing

![FIFO versus class-based queueing](docs/images/fig-13-fifo-vs-class-based-queuing.png)

### Figure 14 — Congestion handling policy

![Congestion handling and fallback policy](docs/images/fig-14-congestion-handling-policy.png)

### Figure 15 — Admission Control workflow

![Admission Control workflow](docs/images/fig-15-admission-control-workflow.png)

### Figure 16 — Digital Twin data collection

![Digital Twin data collection and synchronization](docs/images/fig-16-digital-twin-data-collection.png)

### Figure 17 — Digital Twin simulation and validation

![Digital Twin simulation and experimental validation](docs/images/fig-17-digital-twin-simulation-validation.png)

### Figure 18 — Model validation decision flow

![Model validation and decision flow](docs/images/fig-18-model-validation-decision-flow.png)

### Figure 19 — Four-factory PoC testbed

![Four-factory PoC testbed](docs/images/fig-19-four-factory-poc-testbed.png)

## 10. References and Technical Foundations

The proposal draws on the following standards, technical references, and open-source projects:

- 3GPP TS 23.501 — System Architecture for the 5G System, including network slicing and PNI-NPN architecture.
- 3GPP TS 22.104 — Service requirements for cyber-physical control applications in vertical domains.
- 3GPP TR 38.901 — Channel model for frequencies from 0.5 to 100 GHz, including indoor factory scenarios.
- ITU-T Y.3090 — Digital Twin Network: Requirements and Architecture.
- ETSI GS MEC 003 — Multi-access Edge Computing Framework and Reference Architecture.
- IETF RFC 2681 — A Round-trip Delay Metric for IP Performance Metrics.
- IETF RFC 7680 — A One-Way Loss Metric for IP Performance Metrics.
- NIST/SEMATECH e-Handbook of Statistical Methods — Wilson confidence intervals.
- Open5GS — Open-source 5G Core.
- UERANSIM — 5G UE and gNodeB simulator.
- Linux iproute2 `tc(8)` — Traffic Control.
- ISO 3691-4:2023 — Safety requirements for driverless industrial trucks and their systems.

For complete bibliographic details, consult the project's technical proposal and reference list.

## 11. Project Information

- **Project name:** Park-5G
- **Institution:** Eastern International University (EIU), Vietnam
- **Team:** EIU Park5G
- **Competition:** REV Wireless Innovation Challenge 2026 (REV WIC 2026)
- **Theme:** Innovation in 5G technology applications
- **Focus area:** Smart manufacturing and industrial parks

---

<strong>Park-5G — Shared Private 5G for smarter industrial connectivity.</strong>
