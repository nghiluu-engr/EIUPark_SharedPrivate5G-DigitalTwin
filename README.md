# Park-5G: Shared Private 5G-as-a-Service for Industrial Parks and Digital Twin


[![Competition](https://img.shields.io/badge/REV%20WIC%202026-Round%201%20Proposal-blue)](#)
[![Team](https://img.shields.io/badge/Team-EIU%20Park5G-informational)](#team--contributions)
[![Standards](https://img.shields.io/badge/3GPP-TS%2023.501%20%7C%20TS%2022.104-green)](#architecture--standards)
[![Twin](https://img.shields.io/badge/Digital%20Twin-ITU--T%20Y.3090%20(1%20ms)-teal)](#network-digital-twin)


**Park-5G** is a shared Private 5G-as-a-Service (5GaaS) architecture designed for Small and Medium-sized Enterprises (SMEs) operating inside industrial parks (IPs). Built on the **Public Network Integrated Non-Public Network (PNI-NPN)** model (3GPP TS 23.501), it combines a tri-party operating model, independent two-dimensional traffic isolation (**S-NSSAI** + **DNN**), **Local Breakout (UPF/MEC)**, **SLA-aware Admission Control (CAC)**, and a **1 ms-resolution Network Digital Twin** (ITU-T Y.3090) to validate capacity expansions before deployment.


---


## Key Value Proposition


**CAPEX-to-OPEX Shift:** Shares gNodeB, 5GC, and local MEC infrastructure across clustered SMEs so individual factories do not bear standalone SNPN costs or spectrum licensing overhead.
**Dual-Dimension Isolation:** Separates traffic by **service class (S-NSSAI)** and **tenant identity (DNN)** with local UPF routing and per-factory MEC partitions, targeting zero cross-tenant access ($E_{\text{access}} = 0$).
**Deterministic SLA Protection:** Protects latency-sensitive AGV/drone control against uplink camera bursts using class-based finite queues, spare-capacity redistribution (AGV -> IoT -> Video), and traffic shaping.
**Safe Expansion Gate:** Evaluates proposed device additions against **7 SLA constraints** and statistical validation metrics (95% Wilson upper bound, $\text{MAE}{95}$, out-of-sample false-approval rate $p{\text{sai}}$).


---


## Tri-Party PNI-NPN Operating Model


| Stakeholder | Role in Park-5G |
| :--- | :--- |
| **MNO (Mobile Network Operator)** | Provides licensed spectrum, operates the IP gNodeB, manages 5GC control plane (AMF/SMF), and deploys local UPF/MEC nodes. |
| **Industrial Park Management** | Aggregates demand across SME clusters (recommended viability band: 4–5+ SMEs), provides passive site/power/fiber infrastructure, and coordinates acceptance. |
| **Tenant SMEs** | Subscribe to monthly OPEX plans with device/SLA profiles; connect legacy PLCs, Ethernet, or Wi-Fi equipment via 5G CPE/Gateways. |


---


## 4-Layer Architecture


**Layer 01 – Factory Devices:** AI QC cameras (eMBB UL), AGVs (URLLC), warehouse/environmental sensors (mMTC), and inspection drones (eMBB + URLLC), each bound to authorized S-NSSAI and DNN profiles.
**Layer 02 – Shared RAN:** Common gNodeB supporting UL-heavy TDD scheduling, slot-level PRB allocation, and 5QI-based QoS enforcement.
**Layer 03 – 5GC & Local MEC (CUPS):** Control plane (AMF via N2, SMF via N4) separated from local User Plane (UPF terminating N3, routing via N6 to isolated per-SME MEC partitions) so sensitive production data stays inside the industrial park.
**Layer 04 – Network Digital Twin (ITU-T Y.3090):** Out-of-band telemetry collector (metadata/KPIs only, no payload inspection), 1 ms replay simulator, and human-in-the-loop orchestration/admission control.


---


## Target Workloads & SLA Benchmarks


| Workload | Slice (S-NSSAI) | Design KPI / Constraint | Fallback / Notes |
| :--- | :--- | :--- | :--- |
| **AI QC Cameras** | eMBB UL | 20–50 Mbps/line uplink; $R \le 0.85C$; defect miss rate $f_{\text{QC}} \le f_{\max}$ | Ethernet for fixed lines; bitrate/FPS adaptation |
| **AGVs** | URLLC | RTT $d_{95} < 20\text{ ms}$; packet loss $< 0.1\%$; handover target $\le 50\text{ ms}$ | Local fail-safe stop; priority/guard-band queuing |
| **Warehouse / Env. Sensors** | mMTC | High density (e.g., 3,000 sensors via gateways); burst resilience on shift change | NB-IoT / LoRaWAN for sparse telemetry |
| **Inventory Drones** | eMBB + URLLC | Concurrent HD/4K inspection uplink + low-latency flight control | Dual PDU session / separate QoS flows |


---


## Traffic Isolation, Queuing & Admission Control


**Service-Class Queuing:** Three finite buffers (eMBB, URLLC, mMTC) with experimental baseline weights $w = (0.90, 0.06, 0.04)$ and strict spare-capacity redistribution order: **URLLC → mMTC → eMBB**.
**Congestion Escalation:** Traffic shaping/rate limiting → URLLC reserve protection → class-aware RED/Drop-tail → fallback (NB-IoT/LoRaWAN or local fail-safe).
**CAC Decisions:** Accept, Degrade/Throttle, or Reject (with reason codes), backed by closed-loop KPI monitoring.
**7-Condition Safety Gate:** Approves expansion only when uplink budget, AGV $d_{95} < 20\text{ ms}$, loss rate, video goodput $G_v$, AI miss rate $f_{\text{QC}}$, sensor timeliness $\eta_s$, and $E_{\text{access}} = 0$ all pass. If out-of-sample false approvals occur ($p_{\text{sai}} > 0$), new admissions halt for model recalibration.


---


## Economics Snapshot (Modeling Baseline)


**CAPEX Sharing:** Relative to standalone 5G baseline $K_d = 100$, modeled 10-SME clusters without an extra site show average CAPEX reductions of **84%** (favorable), **65%** (base), and **45%** (conservative).
**Break-Even Pricing:** 36-month NPV modeling (1%/month discount rate, excluding salvage value and taxes) yields illustrative floor prices $p_{\min}$ around **1.03–2.33 units/SME/month** depending on scenario and site expansion jumps ($J = 80$).


---


## PoC Environment & 90-Day Verification Roadmap


The current submission (Round 1) focuses on IP-layer validation and synthetic/modeled baselines rather than commercial RAN PHY/MAC or metallic indoor RF measurements.


**Planned Stack:** Linux, **Open5GS** (5GC), **UERANSIM** (simulated UE/gNodeB), **Linux tc** (bandwidth bottlenecks and queuing), Local MEC admission service, and Web Digital Twin UI.
**Days 1–30 (M1):** Bring up 4-factory PoC (3 flows/factory, 2+ DNNs, Linux tc), verify connectivity, and confirm $E_{\text{access}} = 0$.
**Days 31–60 (M2):** Run paired 5-trial load sweeps (1 factory → 4 factories → mixed traffic → camera ramp-up) comparing FIFO, priority queuing, and priority + CAC; calibrate the 1 ms digital twin.
**Days 61–90 (M3):** Lock twin parameters, run out-of-sample checks ($\text{MAE}{95}$, $p{\text{sai}} = 0$), complete Web Digital Twin integration, update ROI/NPV, and prepare live demo.
**Field Trial (Post-PoC):** Partner with an MNO on commercial 5G SA (PNI-NPN) to measure InF coverage, handover interruption time, AI defect miss rates, and burst packet loss.


---


## Repository Contents (Expected)


docs/ — Technical specification (EIUPark5G_TaiLieuKyThuat.docx) and Round 1 proposal (EIUPark5G_TaiLieuThuyetMinh.docx).
poc/ — Open5GS, UERANSIM, and Linux tc configurations (to be added in M1).
twin/ — 1 ms queue replay simulator, 7-rule admission gate, and web dashboard (to be added in M2–M3).
analysis/ — Uplink budget, queueing, and CAPEX/NPV calculation scripts.


---


## Team & Contributions


**Team:** EIU Park5G — Eastern International University (Vietnam)


**Lưu Gia Nghi (Team Lead):** Overall coordination, PoC & verification direction, traffic/queueing/SLA control modeling, document standardization.
**Nguyễn Thị Trà My:** Context & legal analysis, tri-party demand modeling, PNI-NPN sharing framing.
**Hoàng Thị Bảo Ngọc:** 4-layer PNI-NPN architecture & local data flows, S-NSSAI/DNN isolation, 1 ms digital twin design.
**Nguyễn Hồ Quốc Minh:** Application KPIs, 5G value & alternative comparisons, limitations & roadmap.
**Nguyễn Thanh Thanh:** KPI/comparison support, impact & feasibility analysis, abridged appendix.
