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
	$current = is_array( $current ) ? $current : array();
	if ( ! current_user_can( 'manage_options' ) || ! is_array( $input ) ) {
		return $current;
	}
	$address = isset( $input['address'] ) && is_string( $input['address'] ) ? wp_unslash( $input['address'] ) : '';
	if ( ! feyo_valid_public_key( $address ) ) {
		add_settings_error( 'feyo_settings', 'feyo_address', 'Enter a valid Stellar public address that starts with G.' );
		return $current;
	}
	$code   = isset( $input['code'] ) && is_string( $input['code'] ) ? wp_unslash( $input['code'] ) : '';
	$issuer = isset( $input['issuer'] ) && is_string( $input['issuer'] ) ? wp_unslash( $input['issuer'] ) : '';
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
	$settings = is_array( $settings ) ? $settings : array();
	$address  = isset( $settings['address'] ) && is_string( $settings['address'] ) ? $settings['address'] : '';
	$asset    = isset( $settings['asset'] ) ? $settings['asset'] : 'XLM';
	$code     = is_array( $asset ) && isset( $asset['code'] ) && is_string( $asset['code'] ) ? $asset['code'] : '';
	$issuer   = is_array( $asset ) && isset( $asset['issuer'] ) && is_string( $asset['issuer'] ) ? $asset['issuer'] : '';
	echo '<div class="wrap"><h1>Feyo Testnet request</h1><p>' . esc_html( FEYO_NOTICE ) . '</p>';
	echo '<form method="post" action="options.php">';
	settings_fields( 'feyo_settings' );
	echo '<p><label>Recipient address <input type="text" name="feyo_settings[address]" size="60" value="' . esc_attr( $address ) . '"></label></p>';
	echo '<p><label>Asset code (empty for XLM) <input type="text" name="feyo_settings[code]" value="' . esc_attr( $code ) . '"></label></p>';
	echo '<p><label>Asset issuer <input type="text" name="feyo_settings[issuer]" size="60" value="' . esc_attr( $issuer ) . '"></label></p>';
	submit_button();
	echo '</form></div>';
}

add_shortcode(
	'feyo_request',
	function ( $atts ) {
		$atts = shortcode_atts(
			array(
				'amount'    => '',
				'label'     => '',
				'recipient' => '',
				'asset'     => '',
				'issuer'    => '',
			),
			$atts
		);
		$settings  = get_option( 'feyo_settings', array() );
		$settings  = is_array( $settings ) ? $settings : array();
		$recipient = is_string( $atts['recipient'] ) && '' !== $atts['recipient']
			? $atts['recipient']
			: ( isset( $settings['address'] ) && is_string( $settings['address'] ) ? $settings['address'] : '' );
		$asset     = isset( $settings['asset'] ) ? $settings['asset'] : 'XLM';
		$code      = is_string( $atts['asset'] ) ? $atts['asset'] : '';
		$issuer    = is_string( $atts['issuer'] ) ? $atts['issuer'] : '';
		if ( '' !== $code || '' !== $issuer ) {
			$asset = feyo_request_asset_from_fields( $code, $issuer );
		}
		return feyo_render_request(
			array(
				'address' => $recipient,
				'asset'   => $asset,
			),
			array(
				'amount' => is_string( $atts['amount'] ) ? $atts['amount'] : '',
				'label'  => is_string( $atts['label'] ) ? $atts['label'] : '',
			)
		);
	}
);

function feyo_request_asset_from_fields( $code, $issuer ) {
	if ( ! is_string( $code ) || ! is_string( $issuer ) ) {
		return array(
			'code'   => '',
			'issuer' => '',
		);
	}
	if ( 'XLM' === $code && '' === $issuer ) {
		return 'XLM';
	}
	return array(
		'code'   => $code,
		'issuer' => $issuer,
	);
}

function feyo_render_request_block( $attributes ) {
	$attributes = is_array( $attributes ) ? $attributes : array();
	$code       = isset( $attributes['asset'] ) && is_string( $attributes['asset'] ) ? $attributes['asset'] : '';
	$issuer     = isset( $attributes['issuer'] ) && is_string( $attributes['issuer'] ) ? $attributes['issuer'] : '';
	return feyo_render_request(
		array(
			'address' => isset( $attributes['recipient'] ) && is_string( $attributes['recipient'] ) ? $attributes['recipient'] : '',
			'asset'   => feyo_request_asset_from_fields( $code, $issuer ),
		),
		array(
			'amount' => isset( $attributes['amount'] ) && is_string( $attributes['amount'] ) ? $attributes['amount'] : '',
			'label'  => isset( $attributes['label'] ) && is_string( $attributes['label'] ) ? $attributes['label'] : '',
		)
	);
}

add_action(
	'init',
	function () {
		register_block_type(
			__DIR__ . '/block',
			array(
				'render_callback' => 'feyo_render_request_block',
			)
		);
	}
);
