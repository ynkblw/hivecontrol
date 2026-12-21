from app.configgen import build_plan, generate, line_key, mask, negate, secret_hash
from app.models import Device, DeviceOverrides, PortConfig, RadioOverride, Site, WifiNetwork, HiveSettings

FACTORY = ["system led power-saving-mode", "capwap client silent interval 900"]


def make_site(**kw):
    s = Site(name="Test", device_password="Secret123", hive=HiveSettings(name="office", password="HivePass123"))
    s.wifi = [WifiNetwork(id="w1", ssid="Office WiFi", passphrase="Password123", vlan=20)]
    for k, v in kw.items():
        setattr(s, k, v)
    return s


def make_dev(site, **kw):
    return Device(site_id=site.id, name="AP Flur", **kw)


def simulate_apply(plan, running):
    """Very small HiveOS simulator: apply steps to a running config list."""
    run = [mask(r) for r in running]
    for st in plan.steps:
        cmd = mask(st.command)
        if st.phase == "set":
            k = line_key(cmd)
            run = [r for r in run if line_key(r) != k or r == cmd] if k != cmd.removeprefix("no ") else run
            if cmd not in run:
                run.append(cmd)
        elif st.phase in ("unbind", "reset", "delete"):
            target = cmd
            if target.startswith("no "):
                base = target[3:]
                run = [r for r in run if not (r == base or r.startswith(base + " ") or r.removeprefix("no ") == base)]
            elif target.endswith(" auto"):
                base = target[:-5]
                run = [r for r in run if not r.startswith(base + " ")]
            else:
                run = [r for r in run if r != "no " + target]
    return run


def test_generate_basic():
    site = make_site()
    dev = make_dev(site)
    lines = generate(site, dev)
    assert 'ssid "Office WiFi"' in lines
    assert "security-object hc-w1 security protocol-suite wpa2-aes-psk ascii-key Password123" in lines
    assert "user-profile hc-vlan20 qos-policy def-user-qos vlan-id 20 attribute 20" in lines
    assert "security-object hc-w1 default-user-profile-attr 20" in lines
    assert 'interface wifi0 ssid "Office WiFi"' in lines
    assert 'interface wifi1 ssid "Office WiFi"' in lines
    assert "hive office password HivePass123" in lines
    assert "interface mgt0 hive office" in lines
    assert "hostname AP-Flur" in lines
    assert "no system led power-saving-mode" in lines
    # ordering: profiles before ssid before bindings
    assert lines.index("security-object hc-w1") < lines.index('ssid "Office WiFi"') < lines.index('interface wifi0 ssid "Office WiFi"')


def test_plan_from_factory_and_idempotent():
    site = make_site()
    dev = make_dev(site)
    desired = generate(site, dev)
    plan = build_plan(desired, FACTORY)
    cmds = [s.command for s in plan.steps]
    assert "hive office password HivePass123" in cmds
    assert all(s.phase == "set" for s in plan.steps)
    # after applying, the running config contains the masked lines
    running = [mask(d) for d in desired if d != "config rollback enable"] + ["config rollback enable", "capwap client silent interval 900"]
    secrets = {mask(d): secret_hash(d) for d in desired if mask(d) != d}
    plan2 = build_plan(desired, running, secrets)
    assert plan2.empty, [s.display for s in plan2.steps]


def test_secret_change_resent():
    site = make_site()
    dev = make_dev(site)
    desired = generate(site, dev)
    running = [mask(d) for d in desired]
    secrets = {mask(d): secret_hash(d) for d in desired if mask(d) != d}
    site.wifi[0].passphrase = "NewPassword1"
    desired2 = generate(site, dev)
    plan = build_plan(desired2, running, secrets)
    assert [s.command for s in plan.steps] == ["security-object hc-w1 security protocol-suite wpa2-aes-psk ascii-key NewPassword1"]


def test_remove_network_order():
    site = make_site()
    dev = make_dev(site)
    desired = generate(site, dev)
    running = [mask(d) for d in desired]
    secrets = {mask(d): secret_hash(d) for d in desired if mask(d) != d}
    site.wifi = [WifiNetwork(id="w2", ssid="Guest", security="open")]
    desired2 = generate(site, dev)
    plan = build_plan(desired2, running, secrets)
    cmds = [s.command for s in plan.steps]
    # unbinding first, then new things, deletes at the end in dependency order
    assert cmds[0].startswith('no interface wifi')
    assert cmds.index('no ssid "Office WiFi"') < cmds.index("no security-object hc-w1") < cmds.index("no user-profile hc-vlan20")
    assert cmds.index("ssid Guest") < cmds.index('no ssid "Office WiFi"')
    # sub-lines of deleted objects are not reset individually
    assert not any(c.startswith("no security-object hc-w1 ") for c in cmds)
    assert not any(c.startswith('no ssid "Office WiFi" ') for c in cmds)


def test_wifi_mode_change_rebinds():
    site = make_site()
    dev = make_dev(site)
    desired = generate(site, dev)
    running = [mask(d) for d in desired]
    secrets = {mask(d): secret_hash(d) for d in desired if mask(d) != d}
    site.hive.backhaul = "lan"
    desired2 = generate(site, dev)
    plan = build_plan(desired2, running, secrets)
    cmds = [s.command for s in plan.steps]
    assert cmds.index('no interface wifi1 ssid "Office WiFi"') < cmds.index("interface wifi1 mode access") < cmds.index('interface wifi1 ssid "Office WiFi"')
    # back to auto (dual) -> "no interface wifi1 mode"
    running2 = simulate_apply(plan, running)
    secrets2 = dict(secrets)
    site.hive.backhaul = "auto"
    plan3 = build_plan(generate(site, dev), running2, secrets2)
    cmds3 = [s.command for s in plan3.steps]
    assert "no interface wifi1 mode" in cmds3
    assert cmds3.index('no interface wifi1 ssid "Office WiFi"') < cmds3.index("no interface wifi1 mode") < cmds3.index('interface wifi1 ssid "Office WiFi"')


def test_mesh_dedicated_no_5g_binding():
    site = make_site()
    site.hive.backhaul = "mesh"
    lines = generate(site, make_dev(site))
    assert "interface wifi1 mode backhaul" in lines
    assert not any(l.startswith("interface wifi1 ssid") for l in lines)


def test_mesh_24ghz_is_on_by_default():
    site = make_site()
    assert site.hive.mesh_24ghz
    assert "interface wifi0 mode dual" in generate(site, make_dev(site))


def test_mesh_24ghz_switches_wifi0_to_dual_and_back():
    site = make_site()
    site.hive.mesh_24ghz = False
    dev = make_dev(site)
    before = generate(site, dev)
    running = [mask(d) for d in before]
    secrets = {mask(d): secret_hash(d) for d in before if mask(d) != d}
    ssid = 'interface wifi0 ssid "Office WiFi"'

    site.hive.mesh_24ghz = True
    plan = build_plan(generate(site, dev), running, secrets)
    # only wifi0 is touched, with its SSIDs unbound around the mode change
    assert [s.command for s in plan.steps] == [f"no {ssid}", "interface wifi0 mode dual", ssid]
    running2 = simulate_apply(plan, running)
    assert build_plan(generate(site, dev), running2, secrets).empty

    site.hive.mesh_24ghz = False
    plan2 = build_plan(generate(site, dev), running2, secrets)
    assert [s.command for s in plan2.steps] == [f"no {ssid}", "no interface wifi0 mode", ssid]
    assert sorted(simulate_apply(plan2, running2)) == sorted(running)


def test_mesh_24ghz_with_other_backhaul_modes():
    site = make_site()
    site.hive.mesh_24ghz = True
    site.hive.backhaul = "lan"
    assert not any(l.startswith("interface wifi0 mode") for l in generate(site, make_dev(site)))
    site.hive.backhaul = "mesh"
    lines = generate(site, make_dev(site))
    assert "interface wifi0 mode dual" in lines and "interface wifi1 mode backhaul" in lines
    assert 'interface wifi0 ssid "Office WiFi"' in lines


def test_mesh_24ghz_device_override():
    site = make_site()
    site.hive.mesh_24ghz = False
    dual = make_dev(site, overrides=DeviceOverrides(wifi0_mode="dual"))
    assert "interface wifi0 mode dual" in generate(site, dual)
    site.hive.mesh_24ghz = True
    access = make_dev(site, overrides=DeviceOverrides(wifi0_mode="access"))
    assert not any(l.startswith("interface wifi0 mode") for l in generate(site, access))


def test_mesh_failover_off_covers_every_dual_radio():
    site = make_site()
    site.hive.mesh_24ghz = False
    site.hive.mesh_failover = False
    ng, ac = "no radio profile hc-ng backhaul failover", "no radio profile hc-ac backhaul failover"
    lines = generate(site, make_dev(site))
    assert ac in lines and ng not in lines
    site.hive.mesh_24ghz = True
    lines = generate(site, make_dev(site))
    assert ac in lines and ng in lines


def test_overrides_and_reset():
    site = make_site()
    dev = make_dev(site, overrides=DeviceOverrides(band5=RadioOverride(channel=36, power=12), eth1=PortConfig(mode="access", vlan=30)))
    desired = generate(site, dev)
    assert "interface wifi1 radio channel 36" in desired
    assert "interface wifi1 radio power 12" in desired
    assert "interface eth1 mode bridge-access user-profile-attribute 30" in desired
    assert "user-profile hc-vlan30 qos-policy def-user-qos vlan-id 30 attribute 30" in desired
    running = [mask(d) for d in desired]
    secrets = {mask(d): secret_hash(d) for d in desired if mask(d) != d}
    dev.overrides = DeviceOverrides()
    plan = build_plan(generate(site, dev), running, secrets)
    cmds = [s.command for s in plan.steps]
    assert "interface wifi1 radio power auto" in cmds
    assert "no interface wifi1 radio channel" in cmds
    assert "interface eth1 mode bridge-access" in cmds   # back to the system default (Access)
    assert "no user-profile hc-vlan30" in cmds


def test_eth1_default_is_access():
    site = make_site()
    assert site.defaults.eth1.mode == "access"
    lines = generate(site, make_dev(site))
    assert "interface eth1 mode bridge-access" in lines
    assert lines.index("interface eth1 mac-learning enable") > lines.index("interface eth1 mode bridge-access")


def test_eth1_uplink_override_resets_port():
    site = make_site()
    dev = make_dev(site)
    running = [mask(d) for d in generate(site, dev)]
    dev.overrides = DeviceOverrides(eth1=PortConfig(mode="uplink"))
    desired = generate(site, dev)
    assert not any(l.startswith("interface eth1 ") for l in desired)
    cmds = [s.command for s in build_plan(desired, running, {}).steps]
    assert "no interface eth1 mode" in cmds
    assert cmds.index("no interface eth1 mac-learning enable") < cmds.index("no interface eth1 mode")


def test_eth1_trunk_enables_mac_learning():
    site = make_site()
    dev = make_dev(site, overrides=DeviceOverrides(eth1=PortConfig(mode="trunk")))
    assert "interface eth1 mac-learning enable" in generate(site, dev)


def test_eth1_mac_learning_added_to_existing_access_port():
    site = make_site()
    desired = generate(site, make_dev(site))
    running = [mask(d) for d in desired if "mac-learning" not in d]
    secrets = {mask(d): secret_hash(d) for d in desired if mask(d) != d}
    cmds = [s.command for s in build_plan(desired, running, secrets).steps]
    assert cmds == ["interface eth1 mac-learning enable"]


def test_hive_rename():
    site = make_site()
    dev = make_dev(site)
    desired = generate(site, dev)
    running = [mask(d) for d in desired]
    secrets = {mask(d): secret_hash(d) for d in desired if mask(d) != d}
    site.hive.name = "newhive"
    plan = build_plan(generate(site, dev), running, secrets)
    cmds = [s.command for s in plan.steps]
    assert cmds[-1] == "no hive office"
    assert "interface mgt0 hive newhive" in cmds
    assert not any(c.startswith("no hive office password") for c in cmds)


def test_invisible_lines():
    site = make_site()
    site.wifi[0].security = "wpa2wpa3"
    dev = make_dev(site)
    desired = generate(site, dev)
    trans = "security-object hc-w1 security protocol-suite wpa3-sae transition-mode-enable"
    assert trans in desired
    running = [mask(d) for d in desired if d != trans]
    secrets = {mask(d): secret_hash(d) for d in desired if mask(d) != d}
    assert [s.command for s in build_plan(desired, running, secrets).steps] == [trans]
    assert build_plan(desired, running, secrets, invisible=[trans]).empty


def test_negations():
    assert negate("interface wifi1 radio power 10") == "interface wifi1 radio power auto"
    assert negate("no ssid X inter-station-traffic") == "ssid X inter-station-traffic"
    assert negate("hostname AP") == "no hostname"
    assert negate("system led brightness off") == "no system led brightness"
    assert negate('ssid "A B" hide-ssid') == 'no ssid "A B" hide-ssid'
    assert negate("interface eth1 allowed-vlan 10 - 20") == "no interface eth1 allowed-vlan 10 - 20"


def test_hostname_transliteration():
    from app.models import hostname_from_name
    assert hostname_from_name("AP Büro Süd") == "AP-Buero-Sued"
    assert hostname_from_name("Straße 1") == "Strasse-1"
    assert hostname_from_name("Café") == "Cafe"
