use super::*;

#[test]
fn only_other_unicast_hosts_on_the_selected_subnet_are_usable() {
    let subnet = Subnet {
        local: Ipv4Addr::new(192, 168, 40, 10),
        mask: Ipv4Addr::new(255, 255, 254, 0).to_bits(),
        own: vec![
            Ipv4Addr::new(192, 168, 40, 10),
            Ipv4Addr::new(192, 168, 41, 10),
        ],
    };

    for (endpoint, expected) in [
        ("192.168.41.20:1024", true),
        ("192.168.40.20:65535", true),
        ("192.168.42.20:2048", false),
        ("192.168.40.0:2048", false),
        ("192.168.41.255:2048", false),
        ("192.168.40.10:2048", false),
        ("192.168.41.10:2048", false),
        ("192.168.40.20:1023", false),
        ("[::ffff:192.168.40.20]:2048", false),
        ("[fd00::20]:2048", false),
    ] {
        assert_eq!(
            subnet.accepts(endpoint.parse().unwrap()),
            expected,
            "endpoint {endpoint}"
        );
    }
}

#[test]
fn a_matching_prefix_does_not_admit_a_public_ipv4_address() {
    let subnet = Subnet {
        local: Ipv4Addr::new(172, 16, 10, 1),
        mask: Ipv4Addr::new(255, 0, 0, 0).to_bits(),
        own: vec![Ipv4Addr::new(172, 16, 10, 1)],
    };

    assert!(subnet.accepts("172.31.10.2:2048".parse().unwrap()));
    assert!(!subnet.accepts("172.32.10.2:2048".parse().unwrap()));
}

#[test]
fn only_a_complete_marked_attempt_can_request_lan() {
    let id = attempt().unwrap();
    let raw = wire::fixed::<32>(&id).unwrap();
    assert_eq!(&raw[..8], b"OB-LAN01");
    assert!(requested(&id));

    let mut other = raw;
    other[7] = b'0';
    assert!(!requested(&wire::encode(other)));
    assert!(!requested(&wire::encode(&raw[..31])));
}

#[test]
fn lan_probe_messages_are_bound_to_the_role_and_introduction() {
    let exchange = [0x5b; 32];
    let other_exchange = [0x3c; 32];

    for role in [Role::Computer, Role::Client] {
        let lan = discovery::message(&exchange, role, 2);
        assert_ne!(lan, discovery::message(&exchange, role, 0));
        assert_ne!(lan, discovery::message(&exchange, role, 1));
        assert_ne!(lan, discovery::message(&other_exchange, role, 2));
    }
    assert_ne!(
        discovery::message(&exchange, Role::Computer, 2),
        discovery::message(&exchange, Role::Client, 2)
    );
}

#[test]
fn the_intended_peer_recovers_the_endpoint_from_the_same_introduction() {
    let exchange = [0x5b; 32];
    let (computer, computer_public) = Challenge::generate().unwrap();
    let (client, client_public) = Challenge::generate().unwrap();
    let computer_key = computer.key(&client_public, &exchange).unwrap();
    let client_key = client.key(&computer_public, &exchange).unwrap();
    let encrypted = seal(&computer_key, &exchange, Ipv4Addr::new(10, 0, 0, 2), 41023).unwrap();

    assert!(wire::fixed::<22>(&encrypted).is_ok());
    assert_eq!(
        open(&client_key, &exchange, &encrypted),
        Some("10.0.0.2:41023".parse().unwrap())
    );
}

#[test]
fn an_endpoint_cannot_be_opened_by_another_peer_or_in_another_introduction() {
    let exchange = [0x5b; 32];
    let next_exchange = [0x3c; 32];
    let (computer, computer_public) = Challenge::generate().unwrap();
    let (client, client_public) = Challenge::generate().unwrap();
    let (other_client, _) = Challenge::generate().unwrap();
    let computer_key = computer.key(&client_public, &exchange).unwrap();
    let other_key = other_client.key(&computer_public, &exchange).unwrap();
    let next_key = client.key(&computer_public, &next_exchange).unwrap();
    let encrypted = seal(&computer_key, &exchange, Ipv4Addr::new(10, 0, 0, 2), 41023).unwrap();

    assert_eq!(open(&other_key, &exchange, &encrypted), None);
    assert_eq!(open(&next_key, &next_exchange, &encrypted), None);
    assert_eq!(open(&computer_key, &next_exchange, &encrypted), None);
}

#[test]
fn modified_ciphertext_is_rejected() {
    let exchange = [0x5b; 32];
    let (computer, computer_public) = Challenge::generate().unwrap();
    let (client, client_public) = Challenge::generate().unwrap();
    let computer_key = computer.key(&client_public, &exchange).unwrap();
    let client_key = client.key(&computer_public, &exchange).unwrap();
    let encrypted = seal(&computer_key, &exchange, Ipv4Addr::new(10, 0, 0, 2), 41023).unwrap();
    let mut modified = wire::fixed::<22>(&encrypted).unwrap();
    modified[0] ^= 1;

    assert_eq!(open(&client_key, &exchange, &wire::encode(modified)), None);
}
