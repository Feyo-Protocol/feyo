<?php
/**
 * Pure helpers for the Feyo Testnet request plugin. Nothing here needs WordPress, so the same
 * functions run in the plain PHP tests. Amounts stay text, never floats.
 */

define( 'FEYO_MAX_STROOPS', '9223372036854775807' );
define( 'FEYO_DEFAULT_BASE_URL', 'https://feyo-silk.vercel.app' );
define( 'FEYO_NOTICE', 'Stellar Testnet, no real value.' );

/** Canonical amount text (no trailing fractional zeros), or null when it is not a valid amount. */
function feyo_normalize_amount( $amount ) {
	if ( ! is_string( $amount ) || ! preg_match( '/^(0|[1-9][0-9]*)(?:\.([0-9]{1,7}))?$/', $amount, $m ) ) {
		return null;
	}
	$fraction = isset( $m[2] ) ? $m[2] : '';
	$stroops  = ltrim( $m[1] . str_pad( $fraction, 7, '0' ), '0' );
	if ( '' === $stroops || strlen( $stroops ) > 19 ) {
		return null;
	}
	if ( 19 === strlen( $stroops ) && strcmp( $stroops, FEYO_MAX_STROOPS ) > 0 ) {
		return null;
	}
	$fraction = rtrim( $fraction, '0' );
	return '' === $fraction ? $m[1] : $m[1] . '.' . $fraction;
}

function feyo_base32_decode( $text ) {
	$alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
	$bits     = '';
	for ( $i = 0; $i < strlen( $text ); $i++ ) {
		$position = strpos( $alphabet, $text[ $i ] );
		if ( false === $position ) {
			return null;
		}
		$bits .= str_pad( decbin( $position ), 5, '0', STR_PAD_LEFT );
	}
	$bytes = array();
	for ( $i = 0; $i + 8 <= strlen( $bits ); $i += 8 ) {
		$bytes[] = bindec( substr( $bits, $i, 8 ) );
	}
	return $bytes;
}

/** CRC16-XModem, the checksum Stellar puts at the end of every address. */
function feyo_crc16( $bytes ) {
	$crc = 0;
	foreach ( $bytes as $byte ) {
		$crc ^= ( $byte << 8 );
		for ( $i = 0; $i < 8; $i++ ) {
			$crc = ( $crc & 0x8000 ) ? ( ( $crc << 1 ) ^ 0x1021 ) : ( $crc << 1 );
			$crc &= 0xFFFF;
		}
	}
	return $crc;
}

/** True for a G address whose version byte and checksum are correct, not only its length. */
function feyo_valid_public_key( $address ) {
	if ( ! is_string( $address ) || ! preg_match( '/^G[A-Z2-7]{55}$/', $address ) ) {
		return false;
	}
	$bytes = feyo_base32_decode( $address );
	if ( null === $bytes || 35 !== count( $bytes ) || 48 !== $bytes[0] ) {
		return false;
	}
	$stored = $bytes[33] | ( $bytes[34] << 8 );
	return feyo_crc16( array_slice( $bytes, 0, 33 ) ) === $stored;
}

/**
 * Request link in the same version 1 (native) or version 2 (issued asset) format Feyo creates.
 * $asset is 'XLM' or array( 'code' => ..., 'issuer' => ... ). Returns null for anything invalid.
 */
function feyo_request_link( $base_url, $to, $amount, $asset = 'XLM' ) {
	$normalized = feyo_normalize_amount( $amount );
	if ( null === $normalized || ! feyo_valid_public_key( $to ) ) {
		return null;
	}
	if ( 'XLM' === $asset ) {
		$params = array(
			'v'       => '1',
			'network' => 'testnet',
			'asset'   => 'XLM',
			'to'      => $to,
			'amount'  => $normalized,
		);
	} elseif ( is_array( $asset ) && isset( $asset['code'], $asset['issuer'] )
		&& is_string( $asset['code'] ) && preg_match( '/^[A-Za-z0-9]{1,12}$/', $asset['code'] )
		&& 'XLM' !== strtoupper( $asset['code'] ) && feyo_valid_public_key( $asset['issuer'] ) ) {
		$params = array(
			'v'       => '2',
			'network' => 'testnet',
			'code'    => $asset['code'],
			'issuer'  => $asset['issuer'],
			'to'      => $to,
			'amount'  => $normalized,
		);
	} else {
		return null;
	}
	return rtrim( $base_url, '/' ) . '/app/requests#' . http_build_query( $params, '', '&', PHP_QUERY_RFC1738 );
}

function feyo_escape( $text ) {
	return function_exists( 'esc_html' ) ? esc_html( $text ) : htmlspecialchars( (string) $text, ENT_QUOTES, 'UTF-8' );
}

function feyo_escape_url( $url ) {
	return function_exists( 'esc_url' ) ? esc_url( $url ) : htmlspecialchars( (string) $url, ENT_QUOTES, 'UTF-8' );
}

/**
 * HTML for one request. The label is always shown as plain text. $settings has 'address' and
 * 'asset' ('XLM' or code and issuer); $atts has 'amount' and 'label'.
 */
function feyo_render_request( $settings, $atts ) {
	$base  = isset( $settings['base_url'] ) ? $settings['base_url'] : FEYO_DEFAULT_BASE_URL;
	$asset = isset( $settings['asset'] ) ? $settings['asset'] : 'XLM';
	$to    = isset( $settings['address'] ) ? $settings['address'] : '';
	$link  = feyo_request_link( $base, $to, isset( $atts['amount'] ) ? $atts['amount'] : '', $asset );
	if ( null === $link ) {
		return '<p class="feyo-request feyo-request-error">' . feyo_escape( 'This Feyo payment request is not set up correctly. ' . FEYO_NOTICE ) . '</p>';
	}
	$label   = isset( $atts['label'] ) ? substr( (string) $atts['label'], 0, 100 ) : '';
	$amount  = feyo_normalize_amount( $atts['amount'] );
	$unit    = is_array( $asset ) ? $asset['code'] : 'XLM';
	$html    = '<div class="feyo-request">';
	$html   .= '' !== $label ? '<p><strong>' . feyo_escape( $label ) . '</strong></p>' : '';
	$html   .= '<p>' . feyo_escape( 'Pay ' . $amount . ' ' . $unit . ' to ' . $to ) . '</p>';
	$html   .= '<p><a href="' . feyo_escape_url( $link ) . '" rel="noopener">' . feyo_escape( 'Open the Feyo request' ) . '</a></p>';
	$html   .= '<p><small>' . feyo_escape( FEYO_NOTICE ) . '</small></p></div>';
	return $html;
}
