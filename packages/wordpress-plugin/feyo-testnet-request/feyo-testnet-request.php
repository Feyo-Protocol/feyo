<?php
/**
 * Plugin Name: Feyo Testnet Request
 * Description: Shows a Feyo payment request for Stellar Testnet on a page. Stellar Testnet, no real value.
 * Version: 0.0.1
 * License: MIT
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

require_once __DIR__ . '/includes/functions.php';

add_action(
	'admin_menu',
	function () {
		add_options_page( 'Feyo Testnet request', 'Feyo Testnet request', 'manage_options', 'feyo-testnet-request', 'feyo_settings_page' );
	}
);

add_action(
	'admin_init',
	function () {
		register_setting(
			'feyo_settings',
			'feyo_settings',
			array(
				'type'              => 'array',
				'sanitize_callback' => 'feyo_sanitize_settings',
			)
		);
	}
);

/** Only administrators can change settings; the address checksum is checked, not only its length. */
function feyo_sanitize_settings( $input ) {
	$current = get_option( 'feyo_settings', array() );
	if ( ! current_user_can( 'manage_options' ) || ! is_array( $input ) ) {
		return $current;
	}
	$address = isset( $input['address'] ) ? sanitize_text_field( wp_unslash( $input['address'] ) ) : '';
	if ( ! feyo_valid_public_key( $address ) ) {
		add_settings_error( 'feyo_settings', 'feyo_address', 'Enter a valid Stellar public address that starts with G.' );
		return $current;
	}
	$code   = isset( $input['code'] ) ? sanitize_text_field( wp_unslash( $input['code'] ) ) : '';
	$issuer = isset( $input['issuer'] ) ? sanitize_text_field( wp_unslash( $input['issuer'] ) ) : '';
	$asset  = 'XLM';
	if ( '' !== $code || '' !== $issuer ) {
		$asset = array(
			'code'   => $code,
			'issuer' => $issuer,
		);
		if ( null === feyo_request_link( FEYO_DEFAULT_BASE_URL, $address, '1', $asset ) ) {
			add_settings_error( 'feyo_settings', 'feyo_asset', 'Enter an asset code of 1 to 12 letters or digits and the full issuer address, or leave both empty for XLM.' );
			return $current;
		}
	}
	return array(
		'address' => $address,
		'asset'   => $asset,
	);
}

function feyo_settings_page() {
	if ( ! current_user_can( 'manage_options' ) ) {
		wp_die( esc_html( 'You do not have permission to change these settings.' ) );
	}
	$settings = get_option( 'feyo_settings', array() );
	$address  = isset( $settings['address'] ) ? $settings['address'] : '';
	$asset    = isset( $settings['asset'] ) ? $settings['asset'] : 'XLM';
	echo '<div class="wrap"><h1>Feyo Testnet request</h1><p>' . esc_html( FEYO_NOTICE ) . '</p>';
	echo '<form method="post" action="options.php">';
	settings_fields( 'feyo_settings' );
	echo '<p><label>Recipient address <input type="text" name="feyo_settings[address]" size="60" value="' . esc_attr( $address ) . '"></label></p>';
	echo '<p><label>Asset code (empty for XLM) <input type="text" name="feyo_settings[code]" value="' . esc_attr( is_array( $asset ) ? $asset['code'] : '' ) . '"></label></p>';
	echo '<p><label>Asset issuer <input type="text" name="feyo_settings[issuer]" size="60" value="' . esc_attr( is_array( $asset ) ? $asset['issuer'] : '' ) . '"></label></p>';
	submit_button();
	echo '</form></div>';
}

add_shortcode(
	'feyo_request',
	function ( $atts ) {
		$atts = shortcode_atts(
			array(
				'amount' => '',
				'label'  => '',
			),
			$atts
		);
		return feyo_render_request(
			get_option( 'feyo_settings', array() ),
			array(
				'amount' => sanitize_text_field( $atts['amount'] ),
				'label'  => sanitize_text_field( $atts['label'] ),
			)
		);
	}
);
